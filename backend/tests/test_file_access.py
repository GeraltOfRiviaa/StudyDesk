import asyncio
import hashlib
import os
import sys
import threading
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from bson import ObjectId, Regex
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient
from pymongo import AsyncMongoClient
from starlette.datastructures import Headers
from starlette.requests import ClientDisconnect

with patch.dict(os.environ, {"MONGO_URL": "mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=100"}):
    from main import create_app

from core import bulk, file_content, files, items, links, search, security, tags
from core.file_config import FileSettings
from core.file_deletion import FileDeletionService
from core.storage import generate_storage_path, verify_storage
from models.types import MimeTypesEnum
from models.users import UserPublic
from routers import links as link_routes, tags as tag_routes
from test_file_uploads import pdf


NOW = datetime.now(timezone.utc) - timedelta(minutes=1)
OWNER, OTHER, NOTE, TAG, FOREIGN_TAG = (ObjectId() for _ in range(5))
ACCOUNT = {"_id": OWNER, "email": "owner@example.org", "username": "owner", "created_at": NOW}
OTHER_ACCOUNT = {**ACCOUNT, "_id": OTHER, "email": "other@example.org", "username": "other"}
PNG = MimeTypesEnum.png
PDF = MimeTypesEnum.pdf
CONTENT = b"\x89PNG\r\n\x1a\n" + bytes(range(32))
PUBLIC_KEYS = {"id", "title", "tags", "filename", "mime_type", "size", "created_at", "updated_at"}
MONGO_PORT = os.getenv("STUDYDESK_INTEGRITY_MONGO_PORT")


def file_doc(*, owner=OWNER, title="Slides", mime=PNG, filename="příprava (1).png"):
    file_id = ObjectId()
    return {
        "_id": file_id, "user_id": owner, "title": title, "tags": [TAG], "status": "ready",
        "filename": filename, "mime_type": mime.value, "size": len(CONTENT),
        "sha256": hashlib.sha256(CONTENT).hexdigest(),
        "storage_path": generate_storage_path(owner, file_id, mime), "created_at": NOW, "updated_at": NOW,
    }


def auth_header(app, account=ACCOUNT):
    return {"cookie": f"access_token={security.generate_token(account, app.state.jwt_secret)}"}


@unittest.skipUnless(MONGO_PORT, "Requires disposable MongoDB")
class FileReadinessTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        port = int(MONGO_PORT)
        self.assertNotIn(port, (27017, 27018), "Use a disposable MongoDB port")
        mongo = AsyncMongoClient(f"mongodb://127.0.0.1:{port}/?directConnection=true", tz_aware=True)
        self.addAsyncCleanup(mongo.close)
        self.db = mongo[f"studydesk_file_access_{ObjectId()}"]
        self.addAsyncCleanup(mongo.drop_database, self.db.name)
        for module in (bulk, files, items, links, search, tags, link_routes):
            self.enterContext(patch.object(module, "db", self.db))
        for module, collection in (
            (security, "users"), (tags, "tags"), (tag_routes, "tags"), (links, "links"), (link_routes, "links"),
        ):
            self.enterContext(patch.object(module, f"{collection}_collection", self.db[collection]))
        await self.db.users.insert_many([dict(ACCOUNT), dict(OTHER_ACCOUNT)])
        await self.db.tags.insert_many([
            {"_id": tag, "user_id": user, "name": "Class", "color": "#ffffff", "created_at": NOW, "updated_at": NOW}
            for tag, user in ((TAG, OWNER), (FOREIGN_TAG, OTHER))
        ])
        self.ready = [file_doc(title="Slides A"), file_doc(title="Slides B")]
        self.hidden = [
            {**file_doc(title="A hidden"), "status": status, "updated_at": NOW + timedelta(seconds=1)}
            for status in ("pending", "deleting", None, "Ready", "ready\n", ["ready"], Regex(r"\Aready\z"))
        ]
        missing_status = file_doc(title="A missing status")
        del missing_status["status"]
        self.hidden.append(missing_status)
        self.foreign = file_doc(owner=OTHER)
        await self.db.files.insert_many([*self.ready, *self.hidden, self.foreign])
        await self.db.notes.insert_one({
            "_id": NOTE, "user_id": OWNER, "title": "Note", "tags": [], "created_at": NOW, "updated_at": NOW,
        })

        app = create_app()
        app.state.jwt_secret = token_hex(32)
        app.state.file_settings = FileSettings(Path(self.enterContext(TemporaryDirectory())).resolve(), 128, 128, 128)
        root = app.state.file_settings.root
        app.state.file_storage_identity = verify_storage(root)
        app.state.file_deletions = FileDeletionService(self.db, root, app.state.file_storage_identity)
        self.auth = auth_header(app)
        self.foreign_auth = auth_header(app, OTHER_ACCOUNT)
        self.client = await self.enterAsyncContext(AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test", headers={"X-StudyDesk-Request": "1"},
        ))

    async def test_library_and_file_pages_filter_before_cursor_limits(self):
        visible_ids = [str(row["_id"]) for row in self.ready]
        seen = []
        params = {"limit": 1}
        for _ in range(3):
            response = await self.client.get("/library", headers=self.auth, params=params)
            self.assertEqual(response.status_code, 200, response.text)
            page = response.json()
            self.assertEqual(len(page["items"]), 1)
            seen.append(page["items"][0]["id"])
            params["cursor"] = page["next_cursor"]
        self.assertEqual(seen, sorted(visible_ids, reverse=True) + [str(NOTE)])
        self.assertIsNone(params["cursor"])
        self.assertFalse(page["has_more"])

        params = {"limit": 1, "sort": "title", "order": "asc"}
        first = await self.client.get("/files/", headers=self.auth, params=params)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(first.headers["x-has-more"], "true")
        self.assertEqual(set(first.json()[0]), PUBLIC_KEYS)
        self.assertEqual(first.json()[0]["id"], visible_ids[0])
        last = await self.client.get("/files/", headers=self.auth, params={**params, "cursor": first.headers["x-next-cursor"]})
        self.assertEqual(last.status_code, 200, last.text)
        self.assertEqual(last.headers["x-has-more"], "false")
        self.assertNotIn("x-next-cursor", last.headers)
        self.assertEqual([row["id"] for row in last.json()], visible_ids[1:])

    async def test_metadata_auth_ownership_readiness_and_update(self):
        ready = self.ready[0]
        path = f"/files/{ready['_id']}"
        for method, route in (
            ("GET", "/files/"), ("GET", path), ("PATCH", path), ("GET", path + "/preview"), ("GET", path + "/download"),
        ):
            self.assertEqual((await self.client.request(method, route)).status_code, 401)
        public = await self.client.get(path, headers=self.auth)
        self.assertEqual(public.status_code, 200, public.text)
        self.assertEqual(set(public.json()), PUBLIC_KEYS)
        for status_doc in self.hidden:
            response = await self.client.get(f"/files/{status_doc['_id']}", headers=self.auth)
            self.assertEqual(response.status_code, 404, status_doc)
        for headers, target in ((self.foreign_auth, path), (self.auth, f"/files/{self.hidden[0]['_id']}")):
            self.assertEqual((await self.client.patch(target, headers=headers, json={"title": "Blocked"})).status_code, 404)
            self.assertEqual((await self.client.get(target + "/preview", headers=headers)).status_code, 404)
            self.assertEqual((await self.client.get(target + "/download", headers=headers)).status_code, 404)
        self.assertEqual((await self.client.patch(path, headers=self.auth, json={"tags": [str(FOREIGN_TAG)]})).status_code, 400)
        self.assertEqual((await self.client.patch(path, headers=self.auth, json={"size": 1})).status_code, 422)
        renamed = await self.client.patch(path, headers=self.auth, json={"title": "Week one"})
        self.assertEqual(renamed.status_code, 200, renamed.text)
        self.assertEqual(set(renamed.json()), PUBLIC_KEYS)
        self.assertEqual(renamed.json()["tags"], [str(TAG)])
        cleared = await self.client.patch(path, headers=self.auth, json={"tags": []})
        self.assertEqual(cleared.status_code, 200, cleared.text)
        self.assertEqual((cleared.json()["title"], cleared.json()["tags"]), ("Week one", []))
        stored = await self.db.files.find_one({"_id": ready["_id"]})
        for field in ("storage_path", "sha256", "size", "status"):
            self.assertEqual(stored[field], ready[field])
        self.assertGreater(stored["updated_at"], NOW)

    async def test_links_and_bulk_actions_use_ready_selected_targets(self):
        ready, hidden = self.ready[0]["_id"], self.hidden[0]["_id"]

        def link_payload(file_id):
            return {"item_a_type": "file", "item_a_id": str(file_id), "item_b_type": "note", "item_b_id": str(NOTE)}

        async def post(path, payload):
            return await self.client.post(path, headers=self.auth, json=payload)

        blocked_link = await post("/links/", link_payload(hidden))
        self.assertEqual(blocked_link.status_code, 404)
        self.assertEqual((await post("/links/", link_payload(ready))).status_code, 201)
        await self.db.links.insert_one({
            **link_payload(hidden), "item_a_id": hidden, "item_b_id": NOTE, "user_id": OWNER, "created_at": NOW,
        })
        candidates = await self.client.get("/links/items", headers=self.auth, params={"q": "i", "item_type": "file"})
        self.assertEqual({row["id"] for row in candidates.json()}, {str(file["_id"]) for file in self.ready})
        linked = await self.client.get(f"/links/note/{NOTE}", headers=self.auth)
        self.assertEqual([row["item_id"] for row in linked.json()], [str(ready)])
        self.assertEqual((await self.client.get(f"/links/file/{hidden}", headers=self.auth)).status_code, 404)

        hidden_target = {"items": [{"type": "file", "id": str(hidden)}]}
        for endpoint, payload in (
            ("tags/add", {**hidden_target, "tags": [str(TAG)]}),
            ("tags/remove", hidden_target), ("links/remove", hidden_target),
        ):
            self.assertEqual((await post(f"/bulk/{endpoint}", payload)).status_code, 404)
        skipped = await post("/bulk/delete", hidden_target)
        self.assertEqual((skipped.status_code, skipped.json()), (200, {"deleted": 0, "skipped": 1}))
        ready_target = {"items": [{"type": "file", "id": str(ready)}]}
        self.assertEqual((await post("/bulk/tags/remove", ready_target)).json(), {"matched": 1, "modified": 1})
        self.assertEqual((await post("/bulk/tags/add", {**ready_target, "tags": [str(TAG)]})).json(), {"matched": 1, "modified": 1})
        self.assertEqual((await self.db.files.find_one({"_id": hidden}))["tags"], [TAG])

        unlinked = await post("/bulk/links/remove", {"items": [{"type": "note", "id": str(NOTE)}]})
        self.assertEqual(unlinked.json(), {"deleted": 2})
        self.assertEqual(await self.db.links.count_documents({"user_id": OWNER}), 0)

    async def test_visible_usage_does_not_limit_tag_reference_cleanup(self):
        detail = await self.client.get(f"/tags/{TAG}", headers=self.auth)
        usage = detail.json()["usage"]
        self.assertEqual(usage["total"], 2)
        self.assertEqual(usage["by_collection"]["files"], 2)
        guarded = await self.client.delete("/tags/", headers=self.auth, params={"ids": str(TAG)})
        self.assertEqual(guarded.status_code, 409)
        await self.db.files.update_many({"_id": {"$in": [row["_id"] for row in self.ready]}}, {"$set": {"tags": []}})
        deleted = await self.client.delete("/tags/", headers=self.auth, params={"ids": str(TAG)})
        self.assertEqual((deleted.status_code, deleted.json()), (200, {"deleted": 1}))
        self.assertEqual(await self.db.files.count_documents({"user_id": OWNER, "tags": TAG}), 0)
        self.assertEqual((await self.db.files.find_one({"_id": self.foreign["_id"]}))["tags"], [TAG])


@unittest.skipUnless(sys.platform == "linux", "Managed descriptors are tested in Linux Docker")
class FileContentTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve() / "uploads"
        self.root.mkdir()
        self.identity = verify_storage(self.root)
        self.record = file_doc()
        self.path = self.root / self.record["storage_path"]
        self.path.parent.mkdir()
        self.path.write_bytes(CONTENT)
        self.user = UserPublic(id=OWNER, email=ACCOUNT["email"], username=ACCOUNT["username"], created_at=NOW)
        self.enterContext(patch.object(security, "users_collection", SimpleNamespace(find_one=AsyncMock(return_value=ACCOUNT))))
        self.enterContext(patch.object(file_content, "get_item", side_effect=self.get_visible_file))
        self.enterContext(patch.object(file_content, "logger"))
        self.handles = []
        real_open = file_content.open_managed_file

        def capture_open(*args):
            source = real_open(*args)
            self.handles.append(source)
            return source

        self.opener = self.enterContext(patch.object(file_content, "open_managed_file", side_effect=capture_open))
        app = create_app()
        app.state.jwt_secret = token_hex(32)
        app.state.file_settings = FileSettings(self.root, 128, 128, 128)
        app.state.file_storage_identity = self.identity
        self.auth = auth_header(app)
        self.client = await self.enterAsyncContext(AsyncClient(transport=ASGITransport(app=app), base_url="http://test"))

    async def get_visible_file(self, _user_id, _kind, _file_id, *, not_found_detail):
        if self.record["status"] != "ready":
            raise HTTPException(404, not_found_detail)
        return dict(self.record)

    async def get(self, kind="download", headers=None):
        return await self.client.get(f"/files/{self.record['_id']}/{kind}", headers={**self.auth, **(headers or {})})

    async def test_full_and_single_range_responses_close_the_verified_handle(self):
        preview = await self.get("preview")
        self.assertEqual((preview.status_code, preview.content), (200, CONTENT))
        self.assertEqual(preview.headers["content-type"], "image/png")
        self.assertEqual(preview.headers["content-length"], str(len(CONTENT)))
        self.assertEqual(preview.headers["cache-control"], "private, no-store")
        self.assertEqual(preview.headers["x-content-type-options"], "nosniff")
        self.assertEqual(preview.headers["accept-ranges"], "bytes")
        self.assertEqual(preview.headers["content-disposition"], "inline; filename*=UTF-8''p%C5%99%C3%ADprava%20%281%29.png")

        self.record["filename"] = "slides.png"
        for header, start, end in (("bytes=2-5", 2, 5), ("bytes=4-", 4, len(CONTENT) - 1), ("bytes=-3", len(CONTENT) - 3, len(CONTENT) - 1)):
            with self.subTest(header=header):
                response = await self.get(headers={"Range": header})
                self.assertEqual((response.status_code, response.content), (206, CONTENT[start:end + 1]))
                self.assertEqual(response.headers["content-disposition"], 'attachment; filename="slides.png"')
                self.assertEqual(response.headers["content-range"], f"bytes {start}-{end}/{len(CONTENT)}")
                self.assertEqual(response.headers["content-length"], str(end - start + 1))
        unsatisfiable = await self.get(headers={"Range": f"bytes={len(CONTENT)}-"})
        self.assertEqual(unsatisfiable.status_code, 416)
        self.assertEqual(unsatisfiable.headers["content-range"], f"bytes */{len(CONTENT)}")
        for headers in (
            {"Range": "bytes=0-1,4-5"}, {"Range": "items=0-1"}, {"Range": "bytes=9-3"},
            {"Range": "bytes=0-1", "If-Range": '"unmatched"'},
        ):
            response = await self.get(headers=headers)
            self.assertEqual((response.status_code, response.content), (200, CONTENT))
        self.assertEqual(len(self.handles), 9)
        self.assertTrue(all(source.closed for source in self.handles))

    async def test_integrity_errors_refuse_content_and_temporary_failures_are_distinct(self):
        with patch.object(file_content, "open_managed_file", side_effect=PermissionError("volume denied I/O")):
            await self.assert_content_error(503, "file_storage_unavailable")
        self.path.unlink()
        await self.assert_content_error(409, "file_content_unavailable")
        self.path.mkdir()
        await self.assert_content_error(409, "file_content_unavailable")
        self.path.rmdir()
        outside = self.root / "other.png"
        outside.write_bytes(CONTENT)
        self.path.symlink_to(outside)
        await self.assert_content_error(409, "file_content_unavailable")
        self.path.unlink()
        self.path.write_bytes(CONTENT[:-1])
        await self.assert_content_error(409, "file_content_unavailable")
        self.path.write_bytes(CONTENT[:-1] + b"x")
        await self.assert_content_error(409, "file_content_unavailable")
        for path in ("../other.png", file_doc(owner=OTHER)["storage_path"]):
            with patch.dict(self.record, {"storage_path": path}):
                await self.assert_content_error(409, "file_content_unavailable")
        self.assertEqual(self.record["status"], "ready")
        self.assertEqual(self.path.read_bytes(), CONTENT[:-1] + b"x")
        self.assertTrue(self.handles and all(source.closed for source in self.handles))

    async def assert_content_error(self, status, code):
        response = await self.get(headers={"Range": "bytes=0-1"})
        self.assertEqual(response.status_code, status, response.text)
        self.assertEqual(response.json()["detail"]["code"], code)
        self.assertNotIn("content-range", response.headers)

    async def test_pdf_preview_serves_verified_bytes_and_ranges_with_framing_restrictions(self):
        data = pdf()
        self.record = file_doc(mime=PDF, filename="slides.pdf")
        self.record.update(size=len(data), sha256=hashlib.sha256(data).hexdigest())
        (self.root / self.record["storage_path"]).write_bytes(data)
        preview = await self.get("preview")
        self.assertEqual((preview.status_code, preview.content), (200, data))
        partial = await self.get("preview", headers={"Range": "bytes=0-4"})
        self.assertEqual((partial.status_code, partial.content), (206, b"%PDF-"))
        self.assertEqual(partial.headers["content-range"], f"bytes 0-4/{len(data)}")
        for response in (preview, partial):
            self.assertEqual(response.headers["content-type"], "application/pdf")
            self.assertEqual(response.headers["content-disposition"], 'inline; filename="slides.pdf"')
            self.assertEqual(response.headers["content-security-policy"], "frame-ancestors 'none'")
            self.assertEqual(response.headers["x-frame-options"], "DENY")
            self.assertEqual(response.headers["cache-control"], "private, no-store")
            self.assertEqual(response.headers["x-content-type-options"], "nosniff")
            self.assertEqual(response.headers["accept-ranges"], "bytes")
        download = await self.get()
        self.assertEqual((download.status_code, download.content), (200, data))
        self.assertEqual(download.headers["content-type"], "application/pdf")
        self.assertEqual(download.headers["content-disposition"], 'attachment; filename="slides.pdf"')

    async def test_replaced_storage_is_unavailable_even_when_the_bytes_match(self):
        self.root.rename(self.root.with_name("detached"))
        self.path.parent.mkdir(parents=True)
        self.path.write_bytes(CONTENT)
        await self.assert_content_error(503, "file_storage_unavailable")
        self.assertEqual(self.handles, [])

    def content_response(self):
        return file_content.FileContentResponse(
            self.root, self.identity, self.user, str(self.record["_id"]), Headers(), inline=False,
        )

    async def serve(self, send):
        await self.content_response()({"type": "http", "asgi": {"spec_version": "2.4"}}, AsyncMock(), send)

    async def test_stream_finishes_after_unlink_and_further_access_stops(self):
        chunks = []
        acknowledged = SimpleNamespace(acknowledged=True, matched_count=1, deleted_count=1)

        async def transition(_selector, update):
            self.record.update(update["$set"])
            return acknowledged

        container_refs = AsyncMock(return_value=acknowledged)
        deletions = FileDeletionService({
            "files": SimpleNamespace(
                write_concern=acknowledged, update_one=transition, delete_one=AsyncMock(return_value=acknowledged),
            ),
            "links": SimpleNamespace(write_concern=acknowledged, delete_many=AsyncMock(return_value=acknowledged)),
            "containers": SimpleNamespace(write_concern=acknowledged, update_many=container_refs),
        }, self.root, verify_storage(self.root))

        async def send(message):
            if message["type"] == "http.response.start":
                async with security.account_writer(self.user):
                    await deletions.delete_file(OWNER, self.record)
            else:
                chunks.append(message["body"])

        await asyncio.wait_for(self.serve(send), timeout=3)
        self.assertEqual(b"".join(chunks), CONTENT)
        self.assertFalse(self.path.exists())
        self.assertTrue(self.handles[0].closed)
        self.assertEqual((await self.get()).status_code, 404)
        container_refs.assert_awaited_once()
        self.assertEqual(container_refs.await_args.args[0], {
            "user_id": OWNER, "view": "single", "type": "file", "item_id": {"$in": [self.record["_id"]]},
        })

    async def test_disconnect_before_first_chunk_still_closes_the_handle(self):
        with self.assertRaises(ClientDisconnect):
            await self.serve(AsyncMock(side_effect=OSError("connection closed")))
        self.assertTrue(self.handles[0].closed)

    async def test_cancellation_during_open_joins_worker_and_closes_the_handle(self):
        started = asyncio.Event()
        release = threading.Event()
        loop = asyncio.get_running_loop()
        capture_open = self.opener.side_effect

        def delayed_open(*args):
            loop.call_soon_threadsafe(started.set)
            if not release.wait(5):
                raise TimeoutError("Test did not release open")
            return capture_open(*args)

        self.opener.side_effect = delayed_open
        task = asyncio.create_task(self.serve(AsyncMock()))
        try:
            await asyncio.wait_for(started.wait(), timeout=3)
            task.cancel()
            await asyncio.sleep(0)
            self.assertTrue(security._account_write_locks[self.user.id].locked())
        finally:
            release.set()
            await asyncio.gather(task, return_exceptions=True)
        self.assertTrue(task.cancelled())
        self.assertTrue(self.handles[0].closed)
