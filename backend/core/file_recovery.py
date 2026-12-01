import argparse
import asyncio
import logging
import sys
from collections import Counter
from contextlib import aclosing
from itertools import islice
from uuid import UUID

from anyio import CancelScope
from bson import ObjectId
from fastapi.concurrency import run_in_threadpool
from pymongo import ReadPreference
from pymongo.errors import PyMongoError

from core.collections import file_status_filter
from core.file_config import FileSettings, load_file_settings
from core.file_deletion import FileDeletionError, FileDeletionService
from core.file_recovery_state import FILES_COLLECTION, RecoveryStateStore, files_collection_uuid
from core.files import finish_on_cancel
from core.security import account_lock
from core.storage import (
    StorageError, StorageIdentity, check_storage_identity, inspect_storage_identity, iter_managed_entries, open_managed_file,
    remove_managed_entry, validate_managed_file_path, verify_file_content, verify_storage,
)
from models.files import FileStatusEnum
from models.types import MimeTypesEnum


# The server's default log handler shows recovery outcomes alongside startup messages.
logger = logging.getLogger("uvicorn.error").getChild("file_recovery")
_UNFINISHED = file_status_filter(FileStatusEnum.pending, FileStatusEnum.deleting)
_UNFINISHED_VALUES = {FileStatusEnum.pending.value, FileStatusEnum.deleting.value}
_READY = file_status_filter(FileStatusEnum.ready)


class FileRecoveryService:
    def __init__(self, database, settings: FileSettings, identity: StorageIdentity, deletions: FileDeletionService):
        self._db = database
        self._files = database[FILES_COLLECTION].with_options(read_preference=ReadPreference.PRIMARY)
        self._settings = settings
        self._deletions = deletions
        self.state = RecoveryStateStore(settings.root, identity)
        self._after: ObjectId | None = None
        self._through: ObjectId | None = None

    async def run_startup(self) -> None:
        if sys.platform != "linux":
            # Native development can still run an empty store. Recovery uses Linux no-follow descriptors.
            occupied = await run_in_threadpool(lambda: any(self.state.root.iterdir()))
            if occupied or await self._files.find_one({}, {"_id": 1}) is not None:
                raise StorageError("File recovery for an existing store requires Linux Docker.")
            return

        collection_uuid = await files_collection_uuid(self._db)
        state = await self.state.read()
        if state is None:
            async with aclosing(self._entry_batches()) as batches:
                has_entries = await anext(batches, None) is not None
            if has_entries or await self._files.find_one({}, {"_id": 1}) is not None:
                raise StorageError("Existing Files storage is unmarked. Verify the pair offline before binding it.")
            await self.state.bind(collection_uuid)
            logger.info("Bound the uploads volume to the MongoDB files collection %s", collection_uuid)
        else:
            self.state.load(state)

        await self._check_pairing()
        await self._resolve_reservation()
        async for rows in self._record_pages(_UNFINISHED):
            await self._check_pairing()
            for row in rows:
                await self._recover_record(row)
        await self._verify_ready()
        await self._reconcile_entries(destructive=True)
        await self._check_pairing()
        logger.info("Startup File reconciliation completed")

    async def _check_pairing(self) -> None:
        state = await self.state.read()
        current = await files_collection_uuid(self._db)
        if state is None or state.collection_uuid != current or current != self.state.collection_uuid:
            raise StorageError("Uploads volume and MongoDB files collection do not match. Check the paired storage.")

    async def run_periodically(self) -> None:
        if sys.platform != "linux":
            return
        while True:
            await asyncio.sleep(self._settings.recovery_interval)
            try:
                await self.run_batch()
            except (PyMongoError, OSError, StorageError):
                logger.exception("File recovery paused for this interval. Verify MongoDB and the paired uploads volume.")

    async def run_batch(self) -> None:
        await self._check_pairing()
        await self._resolve_reservation()
        if self._through is None:
            newest = await self._files.find_one(
                {**_UNFINISHED, "_id": {"$type": "objectId"}}, {"_id": 1}, sort=[("_id", -1)],
            )
            if newest is None:
                return
            self._through = newest["_id"]
        rows = await self._page(_UNFINISHED, self._after, self._through)
        for row in rows:
            # Advance before attempting cleanup. Failed records are retried on the next sweep.
            self._after = row["_id"]
            await self._recover_record(row)
        if len(rows) < self._settings.recovery_batch_size or self._after == self._through:
            self._after = self._through = None

    async def _page(self, selector: dict, after=None, through=None) -> list[dict]:
        id_filter = {"$type": "objectId"}
        if after is not None:
            id_filter["$gt"] = after
        if through is not None:
            id_filter["$lte"] = through
        limit = self._settings.recovery_batch_size
        return await (
            self._files.find({**selector, "_id": id_filter}).sort("_id", 1).limit(limit).to_list(length=limit)
        )

    async def _record_pages(self, selector: dict):
        after = None
        while rows := await self._page(selector, after):
            yield rows
            after = rows[-1]["_id"]

    async def _recover_record(self, candidate: dict) -> None:
        file_id = candidate["_id"]
        owner = candidate.get("user_id")
        if not isinstance(owner, ObjectId):
            logger.warning("Preserving unfinished File %s with an invalid owner", file_id)
            return
        async with account_lock(owner):
            guard = self.state.reservation
            if guard and ObjectId(guard.file_id) == file_id:
                return
            # The upload may have published while recovery was waiting for the account lock.
            row = await self._files.find_one({"_id": file_id, "user_id": owner, **_UNFINISHED})
            if row is not None:
                await self._recover_locked(owner, row)

    async def _recover_locked(self, owner: ObjectId, row: dict) -> bool:
        await run_in_threadpool(check_storage_identity, self.state.root, self.state.identity)
        try:
            removed = await self._deletions.recover_file(owner, row)
        except (FileDeletionError, PyMongoError):
            logger.exception("Could not recover File %s. It will be retried.", row["_id"])
            return False
        if removed:
            logger.info("Recovered unfinished File %s", row["_id"])
        return removed

    async def _resolve_reservation(self) -> None:
        guard = self.state.reservation
        if guard is None:
            return
        file_id = ObjectId(guard.file_id)
        owner = ObjectId(guard.owner_id)
        async with account_lock(owner):
            if self.state.reservation != guard:
                return
            await self._check_pairing()
            row = await self._files.find_one({"_id": file_id})
            if row is not None:
                status = row.get("status")
                if not guard.matches(row) or type(status) is not str:
                    logger.error("Preserving conflicting metadata for guarded File %s. Inspect the reservation before retrying.", file_id)
                    return
                if status == FileStatusEnum.ready.value:
                    await self._clear_reservation(file_id)
                elif status in _UNFINISHED_VALUES:
                    if not guard.confirmed:
                        await finish_on_cancel(self.state.set_reservation(guard.model_copy(update={"confirmed": True})))
                    if await self._recover_locked(owner, row):
                        await self._clear_reservation(file_id)
                else:
                    logger.error("Guarded File %s has an invalid lifecycle status. Inspect its metadata.", file_id)
                return

            if guard.confirmed:
                await self._clear_reservation(file_id)
                return
            process = await self._standalone_process_id()
            if process is None:
                logger.error("File %s still blocks uploads. Verify access to the paired standalone MongoDB service.", file_id)
            elif guard.observed_process is None:
                # The first baseline is taken after the original request stopped dispatching its write.
                updated = guard.model_copy(update={"observed_process": process})
                await finish_on_cancel(self.state.set_reservation(updated))
                logger.warning(
                    "File %s is absent. Recorded MongoDB process baseline %s. Restart the paired standalone "
                    "MongoDB service with its data volume retained, then wait for recovery.", file_id, process,
                )
            elif process != guard.observed_process:
                await self._check_pairing()
                if await self._files.find_one({"_id": file_id}, {"_id": 1}) is None:
                    await self._clear_reservation(file_id)
            else:
                logger.warning("File %s still blocks uploads. Restart the paired MongoDB service with its data retained.", file_id)

    async def _standalone_process_id(self) -> str | None:
        hello = await self._db.command("hello")
        if not hello.get("isWritablePrimary") or "setName" in hello or hello.get("msg") == "isdbgrid" or "serviceId" in hello:
            return None
        process = hello.get("topologyVersion", {}).get("processId")
        return str(process) if isinstance(process, ObjectId) else None

    async def _clear_reservation(self, file_id: ObjectId) -> None:
        await finish_on_cancel(self.state.set_reservation(None))
        logger.info("Resolved reservation for File %s. Upload admission and account deletion may resume.", file_id)

    def _verify_ready_file(self, row: dict) -> None:
        with open_managed_file(
            self.state.root, self.state.identity, row.get("storage_path"), row.get("user_id"), row["_id"],
            MimeTypesEnum(row.get("mime_type")),
        ) as source:
            verify_file_content(source, row.get("size"), row.get("sha256"))

    async def _verify_ready(self) -> None:
        async for rows in self._record_pages(_READY):
            await run_in_threadpool(check_storage_identity, self.state.root, self.state.identity)
            for row in rows:
                try:
                    await finish_on_cancel(run_in_threadpool(self._verify_ready_file, row))
                except (StorageError, OSError, ValueError) as error:
                    logger.warning("Preserving ready File %s with unavailable or inconsistent content: %s", row["_id"], error)

    async def _entry_batches(self):
        entries = iter_managed_entries(self.state.root, self.state.identity)

        def read_batch():
            return list(islice(entries, self._settings.recovery_batch_size))

        try:
            while batch := await finish_on_cancel(run_in_threadpool(read_batch)):
                yield batch
        finally:
            with CancelScope(shield=True):
                await finish_on_cancel(run_in_threadpool(entries.close))

    async def _reconcile_entries(self, *, destructive: bool) -> None:
        async with aclosing(self._entry_batches()) as batches:
            async for batch in batches:
                if destructive:
                    await self._check_pairing()
                await self._inspect_entries([path for path, regular in batch if regular], destructive=destructive)

    async def _inspect_entries(self, paths: list[str], *, destructive: bool) -> None:
        if not paths:
            return
        ids = {ObjectId(path.split("/", 1)[1].split(".", 1)[0]) for path in paths}
        names = set(paths) | {path.removesuffix(".tmp") for path in paths}
        by_id = {}
        references = Counter()
        query = {"$or": [{"_id": {"$in": list(ids)}}, {"storage_path": {"$in": list(names)}}]}
        projection = {"user_id": 1, "storage_path": 1, "mime_type": 1, "status": 1, "size": 1, "sha256": 1}
        async with self._files.find(query, projection) as cursor:
            async for row in cursor:
                if row["_id"] in ids:
                    by_id[row["_id"]] = row
                path = row.get("storage_path")
                if isinstance(path, str) and path in names:
                    references[path] += 1
                elif isinstance(path, list):
                    # Malformed references protect the entry and never authorize staging cleanup.
                    for part in path:
                        if isinstance(part, str) and part in names:
                            references[part] += 2

        for path in paths:
            file_id = ObjectId(path.split("/", 1)[1].split(".", 1)[0])
            guard = self.state.reservation
            if guard and ObjectId(guard.file_id) == file_id:
                logger.warning("Preserving %s for unresolved reservation %s", path, file_id)
                continue
            base = path.removesuffix(".tmp")
            record = by_id.get(file_id)
            orphan = record is None and not references[path] and not references[base]
            staged = base != path and not references[path] and references[base] == 1 and self._ready_matches_path(record, base)
            if staged:
                # Preserve a stage beside missing or damaged ready bytes as recovery evidence.
                try:
                    await finish_on_cancel(run_in_threadpool(self._verify_ready_file, record))
                except (StorageError, OSError, ValueError):
                    staged = False
            if not (orphan or staged):
                if base != path:
                    logger.warning("Preserving staging file %s with unresolved metadata references", path)
                continue
            if destructive:
                try:
                    await finish_on_cancel(run_in_threadpool(remove_managed_entry, self.state.root, self.state.identity, path))
                except (StorageError, OSError):
                    logger.exception("Could not remove managed orphan or abandoned stage %s", path)
                    continue
                logger.info("Removed managed orphan or abandoned stage %s (File %s)", path, file_id)
            else:
                logger.info("Managed orphan or abandoned stage found: %s (File %s)", path, file_id)

    @staticmethod
    def _ready_matches_path(row: dict | None, path: str) -> bool:
        if row is None or row.get("status") != FileStatusEnum.ready.value or row.get("storage_path") != path:
            return False
        try:
            validate_managed_file_path(path, row.get("user_id"), row["_id"], MimeTypesEnum(row.get("mime_type")))
        except (StorageError, ValueError):
            return False
        return True

    async def check_only(self) -> bool:
        marker = await self.state.read()
        actual = await files_collection_uuid(self._db)
        paired = marker is not None and marker.collection_uuid == actual
        logger.info("MongoDB files UUID %s, storage UUID %s, pairing %s", actual,
                    marker.collection_uuid if marker else "unmarked", "matches" if paired else "does not match")
        if marker is not None:
            self.state.load(marker)
            if marker.reservation is not None:
                logger.warning("Unresolved reservation guard for File %s", marker.reservation.file_id)
        async for rows in self._record_pages(_UNFINISHED):
            for row in rows:
                logger.info("Unfinished File %s has status %s", row["_id"], row["status"])
        await self._verify_ready()
        await self._reconcile_entries(destructive=False)
        return paired

    async def bind_existing(self, expected: UUID) -> None:
        actual = await files_collection_uuid(self._db)
        if expected != actual or await self.state.read() is not None:
            raise StorageError("Binding requires the current MongoDB files UUID and an unmarked volume.")
        await self.state.bind(actual)
        logger.info("Bound the operator-verified uploads volume to MongoDB files collection %s", actual)


async def _main() -> int:
    parser = argparse.ArgumentParser(description="Inspect or bind paired File storage with the API stopped.")
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--check", action="store_true", help="Report pairing and content discrepancies without writing.")
    modes.add_argument("--bind-existing", type=UUID, metavar="COLLECTION_UUID", help="Bind an operator-verified unmarked volume.")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    from database import db

    settings = load_file_settings()
    try:
        # The offline check can inspect an existing root without writing a probe or creating the marker.
        if args.check:
            identity = await run_in_threadpool(inspect_storage_identity, settings.root)
        else:
            identity = await run_in_threadpool(verify_storage, settings.root)
        recovery = FileRecoveryService(db, settings, identity, FileDeletionService(db, settings.root, identity))
        if args.check:
            return 0 if await recovery.check_only() else 1
        await recovery.bind_existing(args.bind_existing)
        return 0
    except (OSError, StorageError, PyMongoError):
        logger.exception("File recovery command could not inspect or bind the store")
        return 1
    finally:
        await db.client.close()


if __name__ == "__main__":
    raise SystemExit(asyncio.run(_main()))
