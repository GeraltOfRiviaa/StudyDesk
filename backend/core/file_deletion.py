import logging
from collections.abc import Collection
from datetime import datetime, timezone
from pathlib import Path

from bson import ObjectId
from fastapi.concurrency import run_in_threadpool

from core.async_work import finish_on_cancel
from core.collections import ITEM_COLLECTIONS, file_status_filter
from core.container_writes import clear_item_references, settle_pending_write
from core.links import item_links_query
from core.storage import StorageError, StorageIdentity, remove_empty_owner_directory, remove_managed_file, validate_managed_file_path
from models.files import FileStatusEnum
from models.types import MimeTypesEnum, TypesEnum


logger = logging.getLogger(__name__)
_PUBLIC_STATUSES = (FileStatusEnum.ready, FileStatusEnum.deleting)
_RECOVERY_STATUSES = (FileStatusEnum.pending, FileStatusEnum.deleting)
_DELETION_FIELDS = {"_id": 1, "storage_path": 1, "mime_type": 1}
_ACCOUNT_BATCH_SIZE = 100


class FileDeletionError(RuntimeError):
    pass


class FileDeletionService:
    """Remove owned Files while the caller holds the account lock."""

    def __init__(self, database, root: Path, storage_identity: StorageIdentity):
        self._database = database
        self._files = database[ITEM_COLLECTIONS[TypesEnum.file]]
        self._links = database["links"]
        self._root = root
        self._storage_identity = storage_identity

    async def preflight(self, user_id: ObjectId, file_ids: Collection[ObjectId]) -> list[dict]:
        targets = await self._files.find({
            "user_id": user_id, "_id": {"$in": list(file_ids)}, **file_status_filter(*_PUBLIC_STATUSES),
        }, _DELETION_FIELDS).sort("_id", 1).to_list(length=len(file_ids))
        for target in targets:
            self._managed_path(user_id, target)
        return targets

    @staticmethod
    def _managed_path(user_id: ObjectId, target: dict) -> str:
        try:
            return validate_managed_file_path(
                target.get("storage_path"), user_id, target["_id"], MimeTypesEnum(target.get("mime_type")),
            )
        except (StorageError, ValueError) as error:
            raise FileDeletionError(f"File {target['_id']} has invalid storage metadata.") from error

    async def delete_file(self, user_id: ObjectId, target: dict, *, public: bool = True) -> None:
        # If the request is cancelled, keep its account lock until the dispatched cleanup settles.
        statuses = _PUBLIC_STATUSES if public else ()
        await finish_on_cancel(self._cleanup(user_id, target, statuses=statuses))

    async def recover_file(self, user_id: ObjectId, target: dict) -> bool:
        return await finish_on_cancel(self._cleanup(user_id, target, statuses=_RECOVERY_STATUSES, allow_changed=True))

    async def _cleanup(
        self, user_id: ObjectId, target: dict, *, statuses: tuple[FileStatusEnum, ...], allow_changed: bool = False,
    ) -> bool:
        storage_path = self._managed_path(user_id, target)
        if not (self._files.write_concern.acknowledged and self._links.write_concern.acknowledged):
            raise FileDeletionError("File cleanup requires acknowledged writes.")

        await settle_pending_write(self._database, user_id)
        owned = {"user_id": user_id, "_id": target["_id"], "storage_path": storage_path, "mime_type": target["mime_type"]}
        selector = {**owned, **file_status_filter(*statuses)} if statuses else owned
        deleting = await self._files.update_one(selector, {"$set": {
            "status": FileStatusEnum.deleting.value, "updated_at": datetime.now(timezone.utc),
        }})
        # An uncertain or unmatched update cannot authorize removing links or bytes.
        if not deleting.acknowledged:
            raise FileDeletionError("Could not confirm the transition to deleting.")
        if not deleting.matched_count and allow_changed:
            # A late publication can win the pending-to-ready race on the MongoDB server.
            return False
        if deleting.matched_count != 1:
            raise FileDeletionError("Could not confirm the transition to deleting.")

        links = await self._links.delete_many(item_links_query(str(user_id), TypesEnum.file, [target["_id"]]))
        if not links.acknowledged:
            raise FileDeletionError("Could not confirm file link cleanup.")
        await clear_item_references(self._database["containers"], user_id, TypesEnum.file, [target["_id"]])
        try:
            await run_in_threadpool(remove_managed_file, self._root, self._storage_identity, storage_path)
        except (OSError, StorageError) as error:
            raise FileDeletionError(f"Could not remove managed content for file {target['_id']}.") from error

        # Keep the deleting record chargeable until physical cleanup is confirmed.
        removed = await self._files.delete_one({**owned, **file_status_filter(FileStatusEnum.deleting)})
        if not removed.acknowledged or removed.deleted_count != 1:
            raise FileDeletionError("Could not confirm file metadata removal.")
        return True

    async def delete_owned_files(self, user_id: ObjectId) -> None:
        while True:
            targets = await (
                self._files.find({"user_id": user_id}, _DELETION_FIELDS)
                .sort("_id", 1).limit(_ACCOUNT_BATCH_SIZE).to_list(length=_ACCOUNT_BATCH_SIZE)
            )
            if not targets:
                break
            for target in targets:
                await self.delete_file(user_id, target, public=False)

        try:
            await finish_on_cancel(run_in_threadpool(remove_empty_owner_directory, self._root, self._storage_identity, user_id))
        except (OSError, StorageError):
            # File cleanup has completed. Leave a directory that cannot be trimmed for reconciliation.
            logger.warning("Could not remove the empty storage directory for user %s", user_id, exc_info=True)
