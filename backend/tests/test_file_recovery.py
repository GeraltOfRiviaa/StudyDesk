import asyncio
import os
import sys
import threading
import unittest
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from bson import ObjectId
from fastapi import HTTPException
from pymongo import AsyncMongoClient
from pymongo.errors import AutoReconnect

from test_file_access import CONTENT, MONGO_PORT, file_doc
from main import create_app
from core import file_deletion, file_recovery, security
from core.file_config import FileSettings
from core.file_deletion import FileDeletionService
from core.file_recovery import FileRecoveryService
from core.file_recovery_state import ReservationGuard, files_collection_uuid
from core.files import FileUploadService
from core.storage import StorageError, remove_managed_file, verify_storage


def reservation_for(doc: dict) -> ReservationGuard:
    return ReservationGuard(
        owner_id=doc["user_id"], file_id=doc["_id"], storage_path=doc["storage_path"],
        mime_type=doc["mime_type"], size=doc["size"], sha256=doc["sha256"],
    )


def write_fixture(root: Path, doc: dict, data: bytes = CONTENT, *, staged: bool = False) -> Path:
    path = root / (doc["storage_path"] + (".tmp" if staged else ""))
    path.parent.mkdir(exist_ok=True)
    path.write_bytes(data)
    return path


async def seed_recovery_fixture(database, root: Path) -> dict:
    """Set up the startup recovery cases in a disposable, already paired store."""
    owner = ObjectId()
    rows = {name: file_doc(owner=owner, title=f"Recovery fixture {name}") for name in (
        "pending", "deleting", "ready", "corrupt", "missing", "wrong_size", "orphan",
    )}
    rows["pending"]["status"] = "pending"
    rows["deleting"]["status"] = "deleting"
    await database.files.insert_many([row.copy() for name, row in rows.items() if name != "orphan"])
    await database.links.insert_one({
        "user_id": owner, "item_a_type": "file", "item_a_id": rows["deleting"]["_id"],
        "item_b_type": "note", "item_b_id": ObjectId(),
    })
    for name in ("pending", "deleting", "ready", "orphan"):
        write_fixture(root, rows[name])
        write_fixture(root, rows[name], staged=True)
    write_fixture(root, rows["corrupt"], CONTENT[:-1] + b"x")
    write_fixture(root, rows["corrupt"], staged=True)
    write_fixture(root, rows["wrong_size"], CONTENT[:-1])
    return rows


@unittest.skipUnless(MONGO_PORT and sys.platform == "linux", "Requires Linux and disposable MongoDB")
class FileRecoveryTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        port = int(MONGO_PORT)
        self.assertNotIn(port, (27017, 27018), "Use a disposable MongoDB port")
        mongo = AsyncMongoClient(f"mongodb://127.0.0.1:{port}/?directConnection=true&serverSelectionTimeoutMS=3000", tz_aware=True)
        self.addAsyncCleanup(mongo.close)
        self.db = mongo[f"studydesk_file_recovery_{ObjectId()}"]
        self.addAsyncCleanup(mongo.drop_database, self.db.name)
        await self.db.create_collection("files")
        self.directory = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.root = self.directory / "uploads"
        self.root.mkdir()
        self.settings = FileSettings(self.root, 128, 128, 256, recovery_batch_size=1)
        self.recovery = self.new_service()
        await self.recovery.run_startup()

    def new_service(self, *, db=None, root=None):
        database = self.db if db is None else db
        root = self.root if root is None else root
        settings = FileSettings(root, 128, 128, 256, recovery_batch_size=1)
        identity = verify_storage(root)
        return FileRecoveryService(database, settings, identity, FileDeletionService(database, root, identity))

    async def add_file(self, *, status="pending", bad_path=False):
        row = {**file_doc(owner=ObjectId()), "status": status}
        write_fixture(self.root, row)
        if bad_path:
            row["storage_path"] = "../unmanaged"
        await self.db.files.insert_one(row.copy())
        return row

    async def test_startup_reconciles_interrupted_records_and_preserves_unsafe_or_ready_content(self):
        rows = await seed_recovery_fixture(self.db, self.root)
        unknown = self.root / "unmanaged"
        unknown.mkdir()
        nested = self.root / rows["ready"]["storage_path"].split("/", 1)[0] / "unexpected"
        nested.mkdir()
        symlink = self.root / file_doc(owner=rows["ready"]["user_id"])["storage_path"]
        symlink.symlink_to(self.root / rows["ready"]["storage_path"])
        protected = file_doc(owner=rows["ready"]["user_id"])
        protected_path = write_fixture(self.root, protected)
        await self.db.files.insert_one({**protected, "_id": ObjectId(), "status": "legacy"})

        with patch.object(file_recovery.logger, "warning") as warnings, patch("core.storage.logger.warning") as unsafe:
            rebooted = self.new_service()
            self.assertTrue(await rebooted.check_only())
            self.assertTrue((self.root / rows["orphan"]["storage_path"]).exists())
            self.assertEqual(await self.db.files.count_documents({"status": "pending"}), 1)
            await rebooted.run_startup()
            await rebooted.run_startup()
            self.assertTrue(any(rows["corrupt"]["_id"] in call.args for call in warnings.call_args_list))
            self.assertTrue(any(rows["missing"]["_id"] in call.args for call in warnings.call_args_list))
            unsafe.assert_called()

        for name in ("pending", "deleting", "orphan"):
            self.assertIsNone(await self.db.files.find_one({"_id": rows[name]["_id"]}))
            self.assertFalse((self.root / rows[name]["storage_path"]).exists())
            self.assertFalse((self.root / (rows[name]["storage_path"] + ".tmp")).exists())
        for name in ("ready", "corrupt", "missing", "wrong_size"):
            self.assertEqual((await self.db.files.find_one({"_id": rows[name]["_id"]}))["status"], "ready")
        self.assertEqual(await self.db.links.count_documents({}), 0)
        self.assertEqual((self.root / rows["ready"]["storage_path"]).read_bytes(), CONTENT)
        self.assertEqual((self.root / rows["corrupt"]["storage_path"]).read_bytes(), CONTENT[:-1] + b"x")
        self.assertTrue((self.root / (rows["corrupt"]["storage_path"] + ".tmp")).exists())
        self.assertFalse((self.root / (rows["ready"]["storage_path"] + ".tmp")).exists())
        self.assertTrue(all(path.exists() for path in (unknown, nested, symlink, protected_path)))

    async def test_pairing_failure_and_offline_binding_do_not_delete_existing_bytes(self):
        unmarked = self.directory / "unmarked"
        unmarked.mkdir()
        doc = file_doc()
        orphan = write_fixture(unmarked, doc)
        service = self.new_service(root=unmarked)
        with self.assertRaisesRegex(StorageError, "unmarked"):
            await service.run_startup()
        self.assertFalse(await service.check_only())
        with self.assertRaisesRegex(StorageError, "current MongoDB files UUID"):
            await service.bind_existing(uuid4())
        await service.bind_existing(await files_collection_uuid(self.db))
        self.assertTrue(orphan.exists())
        with self.assertRaisesRegex(StorageError, "unmarked volume"):
            await service.bind_existing(await files_collection_uuid(self.db))

        other_db = self.db.client[f"studydesk_recovery_other_{ObjectId()}"]
        self.addAsyncCleanup(self.db.client.drop_database, other_db.name)
        await other_db.create_collection("files")
        env = {"JWT_SECRET": token_hex(32), "FILE_STORAGE_ROOT": str(unmarked)}
        with patch.dict(os.environ, env, clear=True), patch("main.db", other_db):
            app = create_app()
            with self.assertRaisesRegex(StorageError, "do not match"):
                async with app.router.lifespan_context(app):
                    self.fail("A mismatched store must block application startup")
        self.assertTrue(orphan.exists())

    async def test_root_replacement_stops_recovery_before_touching_metadata(self):
        doc = await self.add_file()
        old = self.root.rename(self.directory / "old-uploads")
        self.root.mkdir()
        with self.assertRaisesRegex(StorageError, "verified directory"):
            await self.recovery.run_batch()
        self.assertTrue((old / doc["storage_path"]).exists())
        self.assertEqual((await self.db.files.find_one({"_id": doc["_id"]}))["status"], "pending")

    async def test_periodic_cursor_advances_past_bad_records_and_wraps(self):
        bad = await self.add_file(bad_path=True)
        good = await self.add_file()
        with patch.object(file_recovery.logger, "exception") as log:
            await self.recovery.run_batch()
            await self.recovery.run_batch()
            await self.recovery.run_batch()
        self.assertEqual(log.call_count, 2)
        self.assertIsNotNone(await self.db.files.find_one({"_id": bad["_id"]}))
        self.assertIsNone(await self.db.files.find_one({"_id": good["_id"]}))

    async def test_periodic_rechecks_status_after_waiting_for_active_upload(self):
        pending = await self.add_file()
        waiting = asyncio.Event()
        recover = self.recovery._recover_record

        async def watch_candidate(row):
            waiting.set()
            await recover(row)

        with patch.object(self.recovery, "_recover_record", side_effect=watch_candidate):
            async with security.account_lock(pending["user_id"]):
                task = asyncio.create_task(self.recovery.run_batch())
                await asyncio.wait_for(waiting.wait(), timeout=3)
                await self.db.files.update_one({"_id": pending["_id"]}, {"$set": {"status": "ready"}})
            await asyncio.wait_for(task, timeout=3)
        self.assertTrue((self.root / pending["storage_path"]).exists())
        self.assertEqual((await self.db.files.find_one({"_id": pending["_id"]}))["status"], "ready")

    async def test_conditional_recovery_preserves_a_late_ready_write(self):
        pending = await self.add_file()
        collection = self.db.files

        async def publish_before_transition(selector, update):
            await collection.update_one({"_id": pending["_id"]}, {"$set": {"status": "ready"}})
            return await collection.update_one(selector, update)

        wrapped = SimpleNamespace(write_concern=collection.write_concern, update_one=publish_before_transition)
        with patch.object(self.recovery._deletions, "_files", wrapped):
            await self.recovery.run_batch()
        self.assertTrue((self.root / pending["storage_path"]).exists())
        self.assertEqual((await self.db.files.find_one({"_id": pending["_id"]}))["status"], "ready")

    async def test_absent_guard_survives_api_restart_until_paired_mongo_process_changes(self):
        missing = file_doc()
        orphan = write_fixture(self.root, missing)
        await self.recovery.state.set_reservation(reservation_for(missing))
        restarted = self.new_service()
        await restarted.run_startup()
        self.assertTrue(orphan.exists())
        self.assertIsNotNone(restarted.state.reservation.observed_process)
        self.assertEqual(restarted.state.reservation.observed_process, await restarted._standalone_process_id())
        self.assertEqual((await restarted.state.read()).reservation, restarted.state.reservation)

        uploads = FileUploadService(self.settings, self.db.files, restarted.state)
        with self.assertRaisesRegex(HTTPException, "paused"):
            async with uploads.upload_slot():
                self.fail("An API-only restart must leave admission paused")
        self.assertTrue(uploads.has_unconfirmed_reservation(missing["user_id"]))
        await restarted.run_batch()
        self.assertIsNotNone(restarted.state.reservation)
        with patch.object(restarted, "_standalone_process_id", AsyncMock(return_value=str(ObjectId()))):
            await restarted.run_batch()
        self.assertIsNone((await restarted.state.read()).reservation)
        async with uploads.upload_slot():
            self.assertFalse(uploads.has_unconfirmed_reservation(missing["user_id"]))

    async def test_guarded_ready_and_conflicting_records_are_preserved(self):
        ready = await self.add_file(status="ready")
        await self.recovery.state.set_reservation(reservation_for(ready))
        await self.recovery.run_batch()
        self.assertIsNone(self.recovery.state.reservation)
        self.assertTrue((self.root / ready["storage_path"]).exists())

        conflict = await self.add_file()
        guard = reservation_for({**conflict, "sha256": "0" * 64})
        await self.recovery.state.set_reservation(guard)
        with patch.object(file_recovery.logger, "error"):
            await self.recovery.run_batch()
        self.assertEqual(self.recovery.state.reservation, guard)
        self.assertTrue((self.root / conflict["storage_path"]).exists())
        self.assertEqual((await self.db.files.find_one({"_id": conflict["_id"]}))["status"], "pending")

    async def test_confirmation_survives_uncertain_metadata_removal(self):
        pending = await self.add_file()
        await self.recovery.state.set_reservation(reservation_for(pending))
        collection = self.db.files

        async def lose_delete_reply(selector):
            self.assertTrue((await self.recovery.state.read()).reservation.confirmed)
            await collection.delete_one(selector)
            raise AutoReconnect("lost metadata delete reply")

        wrapped = SimpleNamespace(
            write_concern=collection.write_concern, update_one=collection.update_one, delete_one=lose_delete_reply,
        )
        with patch.object(self.recovery._deletions, "_files", wrapped), patch.object(file_recovery.logger, "exception"):
            await self.recovery.run_batch()
        self.assertTrue((await self.recovery.state.read()).reservation.confirmed)
        self.assertFalse((self.root / pending["storage_path"]).exists())
        self.assertIsNone(await self.db.files.find_one({"_id": pending["_id"]}))
        restarted = self.new_service()
        await restarted.run_startup()
        self.assertIsNone((await restarted.state.read()).reservation)

    async def test_lifespan_joins_periodic_cleanup_on_shutdown(self):
        started = asyncio.Event()
        release = threading.Event()
        loop = asyncio.get_running_loop()

        def delayed_unlink(*args):
            loop.call_soon_threadsafe(started.set)
            if not release.wait(5):
                raise TimeoutError("Test did not release cleanup")
            remove_managed_file(*args)

        env = {"JWT_SECRET": token_hex(32), "FILE_STORAGE_ROOT": str(self.root), "FILE_RECOVERY_INTERVAL_SECONDS": "1"}
        with (patch.dict(os.environ, env, clear=True), patch("main.db", self.db),
              patch.object(file_deletion, "remove_managed_file", side_effect=delayed_unlink)):
            app = create_app()
            lifespan = app.router.lifespan_context(app)
            await lifespan.__aenter__()
            shutdown = None
            try:
                row = await self.add_file()
                await asyncio.wait_for(started.wait(), timeout=5)
                shutdown = asyncio.create_task(lifespan.__aexit__(None, None, None))
                await asyncio.sleep(0)
                self.assertFalse(shutdown.done())
                self.assertTrue(security._account_write_locks[str(row["user_id"])].locked())
            finally:
                release.set()
                if shutdown is not None:
                    await asyncio.wait_for(shutdown, timeout=5)
                else:
                    await lifespan.__aexit__(None, None, None)
        self.assertIsNone(await self.db.files.find_one({"_id": row["_id"]}))
        self.assertFalse(any(task.get_name() == "file-recovery" for task in asyncio.all_tasks()))
