import asyncio
import os
import sys
import threading
import unittest
from dataclasses import replace
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, call, patch
from uuid import uuid4

import bcrypt
from bson import ObjectId
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient, Response
from pymongo import AsyncMongoClient
from pymongo.errors import AutoReconnect

from test_file_access import ACCOUNT, CONTENT, MONGO_PORT, NOTE, NOW, OTHER, OTHER_ACCOUNT, OWNER, auth_header, file_doc
from main import create_app
from core import accounts, bulk, file_deletion, items, links, security
from core.file_config import FileSettings
from core.file_deletion import FileDeletionError, FileDeletionService
from core.file_recovery_state import RecoveryStateStore
from core.files import FileUploadService
from core.limiter import AuthLimiter
from core.storage import StorageError, remove_managed_file, verify_storage
from models.types import TypesEnum
from routers import files as file_routes, users
from seed import clear_demo_data


PASSWORD = "sample-test-password"


def target(item_id, kind="file"):
    return {"type": kind, "id": str(item_id)}


class FileDeletionFailureTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.record = file_doc()
        ack = SimpleNamespace(acknowledged=True, matched_count=1, deleted_count=1)
        self.files = SimpleNamespace(
            write_concern=ack, update_one=AsyncMock(return_value=ack), delete_one=AsyncMock(return_value=ack),
        )
        self.links = SimpleNamespace(write_concern=ack, delete_many=AsyncMock(return_value=ack))
        self.deletions = FileDeletionService({"files": self.files, "links": self.links}, Path("/unused"), (0, 0))
        self.unlink = self.enterContext(patch.object(file_deletion, "remove_managed_file"))

    async def test_uncertain_transitions_and_link_writes_do_not_touch_bytes(self):
        self.files.update_one.side_effect = AutoReconnect("transition reply lost")
        with self.assertRaises(AutoReconnect):
            await self.deletions.delete_file(OWNER, self.record)
        self.links.delete_many.assert_not_awaited()
        self.unlink.assert_not_called()

        self.files.update_one.side_effect = None
        self.files.update_one.return_value = SimpleNamespace(acknowledged=True, matched_count=0)
        with self.assertRaisesRegex(FileDeletionError, "transition"):
            await self.deletions.delete_file(OWNER, self.record)
        self.links.delete_many.assert_not_awaited()

        self.files.update_one.return_value.matched_count = 1
        self.links.delete_many.side_effect = AutoReconnect("link reply lost")
        with self.assertRaises(AutoReconnect):
            await self.deletions.delete_file(OWNER, self.record)
        self.unlink.assert_not_called()
        self.files.delete_one.assert_not_awaited()

    async def test_generic_preflight_flag_cannot_bypass_file_cleanup(self):
        with self.assertRaises(HTTPException) as error:
            await items.delete_items(str(OWNER), TypesEnum.file, [self.record["_id"]], preflighted=True)
        self.assertEqual(error.exception.status_code, 409)


class DemoResetTests(unittest.IsolatedAsyncioTestCase):
    def item_collection(self, name, item_id):
        cursor = MagicMock()
        cursor.limit.return_value = cursor
        cursor.to_list = AsyncMock(side_effect=[[{"_id": item_id}], []])
        return SimpleNamespace(name=name, find=MagicMock(return_value=cursor))

    async def test_stops_before_other_deletions_when_a_skipped_file_remains(self):
        file_id = ObjectId()
        files = self.item_collection("files", file_id)
        files.find_one = AsyncMock(return_value={"_id": file_id})
        db = MagicMock()
        db.__getitem__.return_value = files
        client = SimpleNamespace(request=AsyncMock(return_value=Response(200, json={"deleted": 0, "skipped": 1})))

        with self.assertRaisesRegex(SystemExit, "Some demo files are still present"):
            await clear_demo_data(db, OWNER, client)

        db.__getitem__.assert_called_once_with("files")
        files.find.assert_called_once_with({"user_id": OWNER}, {"_id": 1})
        files.find_one.assert_awaited_once_with({"user_id": OWNER, "_id": {"$in": [file_id]}})
        client.request.assert_awaited_once_with("POST", "/bulk/delete", json={"items": [target(file_id)]})

    async def test_routes_items_through_bulk_delete_before_sweeping_owned_collections(self):
        names = {"files": "file", "notes": "note", "forms": "form", "events": "event"}
        item_ids = {name: ObjectId() for name in names}
        collections = {name: self.item_collection(name, item_id) for name, item_id in item_ids.items()}
        sweep = ("links", "containers", "form_responses", "form_attempts", "tags")
        for name in sweep:
            collections[name] = SimpleNamespace(delete_many=AsyncMock(return_value=SimpleNamespace(deleted_count=0)))
        db = MagicMock()
        db.__getitem__.side_effect = collections.__getitem__
        client = SimpleNamespace(request=AsyncMock(return_value=Response(200, json={"deleted": 1, "skipped": 0})))

        await clear_demo_data(db, OWNER, client)

        self.assertEqual(db.__getitem__.call_args_list, [call(name) for name in (*names, *sweep)])
        self.assertEqual(client.request.await_args_list, [
            call("POST", "/bulk/delete", json={"items": [target(item_ids[name], kind)]})
            for name, kind in names.items()
        ])
        for name in names:
            self.assertEqual(collections[name].find.call_args_list, [call({"user_id": OWNER}, {"_id": 1})] * 2)
        for name in sweep:
            collections[name].delete_many.assert_awaited_once_with({"user_id": OWNER})


@unittest.skipUnless(sys.platform == "linux", "Managed deletion uses Linux directory descriptors")
class FileDeletionStorageTests(unittest.TestCase):
    def test_requires_verified_root_and_refuses_symlinked_staging_entry(self):
        parent = Path(self.enterContext(TemporaryDirectory())).resolve()
        root = parent / "root"
        root.mkdir()
        identity = verify_storage(root)
        doc = file_doc()
        final = root / doc["storage_path"]
        final.parent.mkdir()
        final.write_bytes(CONTENT)
        unrelated = parent / "unrelated"
        unrelated.write_bytes(b"keep")
        staging = final.with_suffix(final.suffix + ".tmp")
        staging.symlink_to(unrelated)
        with self.assertRaisesRegex(StorageError, "regular file"):
            remove_managed_file(root, identity, doc["storage_path"])
        self.assertTrue(final.exists())
        self.assertTrue(staging.is_symlink())
        self.assertEqual(unrelated.read_bytes(), b"keep")

        original_root = root.rename(parent / "old-root")
        root.mkdir()
        with self.assertRaisesRegex(StorageError, "verified directory"):
            remove_managed_file(root, identity, doc["storage_path"])
        self.assertTrue((original_root / doc["storage_path"]).exists())

    def test_repeated_cleanup_accepts_missing_entries_under_the_verified_root(self):
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        identity = verify_storage(root)
        doc = file_doc()
        filename = root / doc["storage_path"]
        filename.parent.mkdir()
        filename.write_bytes(CONTENT)
        staged = filename.with_suffix(filename.suffix + ".tmp")
        staged.write_bytes(b"staging")

        for _ in range(2):
            remove_managed_file(root, identity, doc["storage_path"])
            self.assertFalse(filename.exists())
            self.assertFalse(staged.exists())


@unittest.skipUnless(MONGO_PORT and sys.platform == "linux", "Requires Linux and disposable MongoDB")
class FileDeletionIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        port = int(MONGO_PORT)
        self.assertNotIn(port, (27017, 27018), "Use a disposable MongoDB port")
        mongo = AsyncMongoClient(
            f"mongodb://127.0.0.1:{port}/?directConnection=true&serverSelectionTimeoutMS=3000", tz_aware=True,
        )
        self.addAsyncCleanup(mongo.close)
        self.db = mongo[f"studydesk_file_delete_{ObjectId()}"]
        self.addAsyncCleanup(mongo.drop_database, self.db.name)
        for module in (accounts, items, links):
            self.enterContext(patch.object(module, "db", self.db))
        for module in (security, users):
            self.enterContext(patch.object(module, "users_collection", self.db.users))
        for module in (users, bulk, file_routes):
            self.enterContext(patch.object(module.logger, "exception"))
        for account in (ACCOUNT, OTHER_ACCOUNT):
            password_hash = bcrypt.hashpw(PASSWORD.encode(), bcrypt.gensalt(rounds=4)).decode()
            await self.db.users.insert_one({**account, "password_hash": password_hash})
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.settings = FileSettings(self.root, 128, 128, 256, disk_headroom=1)
        identity = verify_storage(self.root)
        self.deletions = FileDeletionService(self.db, self.root, identity)
        self.state = RecoveryStateStore(self.root, identity)
        await self.state.bind(uuid4())
        self.uploads = FileUploadService(self.settings, self.db.files, self.state)
        app = create_app()
        app.state.jwt_secret = token_hex(32)
        app.state.auth_limiter = AuthLimiter()
        app.state.auth_cookie_secure = False
        app.state.file_settings = self.settings
        app.state.file_deletions = self.deletions
        app.state.file_uploads = self.uploads
        self.auth = {OWNER: auth_header(app), OTHER: auth_header(app, OTHER_ACCOUNT)}
        self.client = await self.enterAsyncContext(AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test", headers={"X-StudyDesk-Request": "1"},
        ))

    async def add_file(self, *, status="ready", owner=OWNER, final=True, staged=False):
        doc = {**file_doc(owner=owner), "status": status}
        await self.db.files.insert_one(doc)
        path = self.root / doc["storage_path"]
        path.parent.mkdir(exist_ok=True)
        if final:
            path.write_bytes(CONTENT)
        if staged:
            path.with_suffix(path.suffix + ".tmp").write_bytes(b"staging")
        return doc

    async def add_note(self):
        await self.db.notes.insert_one({"_id": NOTE, "user_id": OWNER})

    async def link_file(self, file_id, owner=OWNER):
        await self.db.links.insert_one({
            "user_id": owner, "item_a_type": "file", "item_a_id": file_id, "item_b_type": "note", "item_b_id": NOTE,
        })

    async def delete_file(self, doc, *, as_owner=OWNER):
        return await self.client.delete(f"/files/{doc['_id']}", headers=self.auth[as_owner])

    async def delete_account(self, owner=OWNER):
        return await self.client.request("DELETE", "/auth/me", headers=self.auth[owner], json={"password": PASSWORD})

    async def test_individual_deletion_checks_ownership_and_resumes_deleting_files(self):
        ready = await self.add_file(staged=True)
        pending = await self.add_file(status="pending", final=False, staged=True)
        deleting = await self.add_file(status="deleting", final=False)
        bad_status = await self.add_file(status=["ready"])
        await self.link_file(ready["_id"])
        await self.link_file(ready["_id"], owner=OTHER)

        self.assertEqual((await self.client.delete(f"/files/{ready['_id']}")).status_code, 401)
        self.assertEqual((await self.delete_file(ready, as_owner=OTHER)).status_code, 404)
        self.assertEqual((await self.delete_file(pending)).status_code, 404)
        self.assertEqual((await self.delete_file(bad_status)).status_code, 404)
        for doc in (ready, deleting):
            response = await self.delete_file(doc)
            self.assertEqual((response.status_code, response.json()), (200, {"deleted": 1}))
            self.assertIsNone(await self.db.files.find_one({"_id": doc["_id"]}))
        self.assertEqual((await self.delete_file(ready)).status_code, 404)
        self.assertTrue((self.root / (pending["storage_path"] + ".tmp")).exists())
        self.assertFalse((self.root / ready["storage_path"]).exists())
        self.assertFalse((self.root / (ready["storage_path"] + ".tmp")).exists())
        self.assertEqual(await self.db.links.count_documents({"user_id": OWNER}), 0)
        self.assertEqual(await self.db.links.count_documents({"user_id": OTHER}), 1)

    async def test_mixed_bulk_preflights_every_group_and_reports_confirmed_file_progress(self):
        await self.add_note()
        first = await self.add_file()
        failed = await self.add_file(staged=True)
        pending = await self.add_file(status="pending", final=False, staged=True)
        form_id = ObjectId()
        await self.db.forms.insert_one({"_id": form_id, "user_id": OWNER})
        await self.db.form_responses.insert_one({"form_id": form_id, "user_id": OTHER})
        targets = [target(NOTE, "note"), *(target(doc["_id"]) for doc in (first, failed, pending))]

        async def bulk_delete(batch):
            return await self.client.post("/bulk/delete", headers=self.auth[OWNER], json={"items": batch})

        blocked = await bulk_delete([*targets, target(form_id, "form")])
        self.assertEqual(blocked.status_code, 409)
        self.assertTrue((self.root / first["storage_path"]).exists())
        self.assertIsNotNone(await self.db.notes.find_one({"_id": NOTE}))

        await self.db.files.update_one({"_id": failed["_id"]}, {"$set": {"storage_path": "../wrong"}})
        bad_path = await bulk_delete(targets)
        self.assertEqual(bad_path.status_code, 503)
        self.assertEqual(bad_path.json()["detail"]["completed_items"], [])
        self.assertIsNotNone(await self.db.notes.find_one({"_id": NOTE}))
        self.assertEqual((await self.db.files.find_one({"_id": first["_id"]}))["status"], "ready")
        await self.db.files.update_one({"_id": failed["_id"]}, {"$set": {"storage_path": failed["storage_path"]}})

        def fail_second(root, identity, path):
            if path == failed["storage_path"]:
                raise PermissionError("unlink denied")
            remove_managed_file(root, identity, path)

        with patch.object(file_deletion, "remove_managed_file", side_effect=fail_second):
            partial = await bulk_delete(targets)
        self.assertEqual(partial.status_code, 503)
        detail = partial.json()["detail"]
        self.assertEqual(detail["completed_items"], [target(NOTE, "note"), target(first["_id"])])
        self.assertEqual(detail["deleted"], 2)
        self.assertEqual((await self.db.files.find_one({"_id": failed["_id"]}))["status"], "deleting")
        self.assertTrue((self.root / failed["storage_path"]).exists())

        size = len(CONTENT)
        quota = FileUploadService(
            replace(self.settings, max_size=size, user_quota=2 * size, global_quota=2 * size), self.db.files, self.state,
        )
        with self.assertRaises(HTTPException) as full:
            await quota._check_capacity(OTHER, size)
        self.assertEqual(full.exception.status_code, 409)
        retried = await bulk_delete([target(failed["_id"]), target(pending["_id"])])
        self.assertEqual((retried.status_code, retried.json()), (200, {"deleted": 1, "skipped": 1}))
        await quota._check_capacity(OTHER, size)

    async def test_metadata_failure_keeps_reservation_after_unlink_and_retries(self):
        doc = await self.add_file(staged=True)
        collection = SimpleNamespace(
            find=self.db.files.find, update_one=self.db.files.update_one, write_concern=self.db.files.write_concern,
            delete_one=AsyncMock(side_effect=AutoReconnect("metadata delete reply lost")),
        )
        with patch.object(self.deletions, "_files", collection):
            self.assertEqual((await self.delete_file(doc)).status_code, 503)
        self.assertFalse((self.root / doc["storage_path"]).exists())
        self.assertFalse((self.root / (doc["storage_path"] + ".tmp")).exists())
        self.assertEqual((await self.db.files.find_one({"_id": doc["_id"]}))["status"], "deleting")
        self.assertEqual((await self.delete_file(doc)).status_code, 200)
        self.assertIsNone(await self.db.files.find_one({"_id": doc["_id"]}))

    async def test_account_retries_cleanup_before_sweeping_other_data_and_deletes_user_last(self):
        await self.add_note()
        ready = await self.add_file(staged=True)
        await self.add_file(status="pending", final=False, staged=True)
        await self.add_file(status="deleting", final=False)
        foreign = await self.add_file(owner=OTHER)
        await self.link_file(ready["_id"])
        with patch.object(file_deletion, "remove_managed_file", side_effect=OSError("storage offline")):
            failure = await self.delete_account()
        self.assertEqual(failure.status_code, 503)
        self.assertIsNotNone(await self.db.notes.find_one({"_id": NOTE}))
        self.assertIsNotNone(await self.db.users.find_one({"_id": OWNER}))

        response = await self.delete_account()
        self.assertEqual(response.status_code, 204, response.text)
        self.assertEqual(await self.db.files.count_documents({"user_id": OWNER}), 0)
        self.assertIsNone(await self.db.notes.find_one({"_id": NOTE}))
        self.assertIsNone(await self.db.users.find_one({"_id": OWNER}))
        self.assertFalse((self.root / str(OWNER)).exists())
        self.assertTrue((self.root / foreign["storage_path"]).exists())

    async def test_unconfirmed_upload_blocks_only_the_affected_account(self):
        database = SimpleNamespace(insert_one=AsyncMock(side_effect=AutoReconnect()))
        pending = {**file_doc(), "status": "pending"}
        with patch.object(self.uploads, "_collection", database), patch("core.files.logger.error"):
            with self.assertRaisesRegex(HTTPException, "paused"):
                await self.uploads._reserve(pending)
        self.assertEqual((await self.delete_account(OWNER)).status_code, 503)
        self.assertEqual((await self.delete_account(OTHER)).status_code, 204)
        self.assertIsNotNone(await self.db.users.find_one({"_id": OWNER}))

    async def test_different_owners_delete_concurrently_while_upload_lock_is_held(self):
        first, second = await self.add_file(), await self.add_file(owner=OTHER)
        barrier = threading.Barrier(2, timeout=4)

        def simultaneous_unlink(*args):
            barrier.wait()
            remove_managed_file(*args)

        with patch.object(file_deletion, "remove_managed_file", side_effect=simultaneous_unlink):
            async with self.uploads._upload_lock:
                responses = await asyncio.wait_for(asyncio.gather(
                    self.delete_file(first), self.delete_file(second, as_owner=OTHER),
                ), timeout=6)
        self.assertEqual([response.status_code for response in responses], [200, 200])

    async def test_cancelled_deletion_waits_for_unlink_before_releasing_account_lock(self):
        doc = await self.add_file()
        started = asyncio.Event()
        release = threading.Event()
        loop = asyncio.get_running_loop()

        def delayed_unlink(*args):
            loop.call_soon_threadsafe(started.set)
            if not release.wait(5):
                raise TimeoutError("Test did not release unlink")
            remove_managed_file(*args)

        with patch.object(file_deletion, "remove_managed_file", side_effect=delayed_unlink):
            request = asyncio.create_task(self.delete_file(doc))
            try:
                await asyncio.wait_for(started.wait(), timeout=3)
                request.cancel()
                await asyncio.sleep(0)
                self.assertFalse(request.done())
                self.assertTrue(security._account_write_locks[str(OWNER)].locked())
            finally:
                release.set()
                await asyncio.gather(request, return_exceptions=True)
        self.assertTrue(request.cancelled())
        self.assertIsNone(await self.db.files.find_one({"_id": doc["_id"]}))
        self.assertFalse((self.root / doc["storage_path"]).exists())
