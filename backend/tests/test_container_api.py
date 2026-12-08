import asyncio
import os
import unittest
from datetime import datetime
from itertools import combinations
from secrets import token_hex
from tempfile import TemporaryDirectory
from unittest.mock import patch

from bson import ObjectId
from httpx import ASGITransport, AsyncClient
from pymongo import AsyncMongoClient
from pymongo.errors import AutoReconnect

with patch.dict(os.environ, {"MONGO_URL": "mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=100"}):
    from main import create_app

from core import accounts, bulk, container_writes, containers, file_deletion, items, links, security, tags
from core.container_layout import overlaps
from core.storage import generate_storage_path
from models.container import BREAKPOINTS, MAX_CONTAINERS_PER_USER, ContainerLayout
from models.types import MimeTypesEnum
from routers import users as user_routes
from seed import clear_demo_data
from test_containers import NOW, create_fields


ORIGIN = "http://localhost:5173"
OWNER, OTHER = ObjectId(), ObjectId()
MONGO_PORT = os.getenv("STUDYDESK_INTEGRITY_MONGO_PORT")


def move(container_id, breakpoint, y, *, x=0, w=3, h=2):
    return {"id": container_id, "layout": {breakpoint: {"x": x, "y": y, "w": w, "h": h}}}


class ContainerOpenApiTests(unittest.TestCase):
    def test_routes_describe_cookie_auth_and_layout_examples(self):
        with patch.dict(os.environ, {"FRONTEND_ORIGINS": ORIGIN}):
            spec = create_app().openapi()
        paths = {path: operations for path, operations in spec["paths"].items() if path.startswith("/containers")}
        self.assertEqual({path: set(operations) for path, operations in paths.items()}, {
            "/containers/": {"get", "post"},
            "/containers/layout": {"patch"},
            "/containers/{container_id}": {"get", "patch", "delete"},
        })
        for operations in paths.values():
            for operation in operations.values():
                self.assertEqual(operation["security"], [{"SessionCookie": []}])
                self.assertIn("401", operation["responses"])
        create = paths["/containers/"]["post"]["requestBody"]["content"]["application/json"]
        self.assertIn("calendar", create["examples"])
        layout = paths["/containers/layout"]["patch"]
        self.assertIn("move", layout["requestBody"]["content"]["application/json"]["examples"])
        for status in ("409", "503"):
            self.assertIn("example", layout["responses"][status]["content"]["application/json"])
        schemas = spec["components"]["schemas"]
        self.assertTrue({"layout", "expected_versions"} <= set(schemas["ContainerCreateRequest"]["required"]))
        rectangle = schemas["ContainerLayout"]["properties"]
        self.assertEqual(rectangle["h"]["maximum"], 900)
        self.assertIn("27000", rectangle["y"]["description"])
        self.assertEqual(set(schemas["ContainerLayoutVersions"]["properties"]), set(BREAKPOINTS))
        for field in ("type", "view", "layout", "user_id"):
            self.assertNotIn(field, schemas["ContainerSettingsUpdate"]["properties"])
        self.assertNotIn("user_id", schemas["ContainerPublic"]["properties"])


@unittest.skipUnless(MONGO_PORT, "Requires disposable MongoDB")
class ContainerApiTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        port = int(MONGO_PORT)
        self.assertNotIn(port, (27017, 27018), "Use a disposable MongoDB port")
        mongo = AsyncMongoClient(
            f"mongodb://127.0.0.1:{port}/?directConnection=true&serverSelectionTimeoutMS=3000", tz_aware=True,
        )
        self.addAsyncCleanup(mongo.close)
        self.db = mongo[f"studydesk_container_api_{ObjectId()}"]
        self.addAsyncCleanup(mongo.drop_database, self.db.name)
        self.enterContext(patch.dict(os.environ, {
            "JWT_SECRET": token_hex(32), "FRONTEND_ORIGINS": ORIGIN,
            "AUTH_COOKIE_SECURE": "false", "FORWARDED_ALLOW_IPS": "",
            "FILE_STORAGE_ROOT": os.path.realpath(self.enterContext(TemporaryDirectory())),
        }))
        self.enterContext(patch("main.db", self.db))
        for module in (accounts, bulk, containers, items, links, tags):
            self.enterContext(patch.object(module, "db", self.db))
        self.enterContext(patch.object(links, "links_collection", self.db.links))
        self.enterContext(patch.object(security, "users_collection", self.db.users))
        self.enterContext(patch.object(user_routes, "users_collection", self.db.users))
        self.enterContext(patch.object(tags, "tags_collection", self.db.tags))
        self.enterContext(patch.object(container_writes, "pending_writes", {}))
        app = create_app()
        self.app = app
        await self.enterAsyncContext(app.router.lifespan_context(app))
        users = [
            {"_id": oid, "username": name, "email": f"{name}@example.org", "created_at": NOW}
            for oid, name in ((OWNER, "container_owner"), (OTHER, "container_other"))
        ]
        await self.db.users.insert_many(users)
        self.cookies = {user["_id"]: f"access_token={security.generate_token(user, app.state.jwt_secret)}" for user in users}
        self.client = await self.enterAsyncContext(AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test", headers={"X-StudyDesk-Request": "1"},
        ))

    async def request(self, method, path="/containers/", *, owner=OWNER, headers=None, **options):
        cookie = {"cookie": self.cookies[owner]} if owner is not None else {}
        return await self.client.request(method, path, headers={**cookie, **(headers or {})}, **options)

    async def create_payload(self, *, owner=OWNER, **fields):
        saved = await self.snapshot(owner=owner)
        payload = create_fields(fields.get("view", "table"), **{key: value for key, value in fields.items() if key != "view"})
        if "layout" not in fields:
            for point, rectangle in payload["layout"].items():
                rectangle["y"] = max((item["layout"][point]["y"] + item["layout"][point]["h"]
                                      for item in saved["items"]), default=0)
        return {**payload, "expected_versions": saved["layout_versions"]}

    async def create(self, *, owner=OWNER, **fields):
        response = await self.request("POST", owner=owner, json=await self.create_payload(owner=owner, **fields))
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    async def snapshot(self, *, owner=OWNER):
        response = await self.request("GET", owner=owner)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    async def save(self, snapshot, *moves):
        versions = {key: snapshot["layout_versions"][key] for item in moves for key in item["layout"]}
        return await self.request("PATCH", "/containers/layout", json={"expected_versions": versions, "items": moves})

    def assert_collision_free(self, snapshot, breakpoint):
        rectangles = [ContainerLayout.model_validate(item["layout"][breakpoint]) for item in snapshot["items"]]
        self.assertFalse(any(overlaps(left, right) for left, right in combinations(rectangles, 2)))

    async def add_item(self, item_type, item_id=None, *, owner=OWNER):
        item_id = item_id or ObjectId()
        document = {"_id": item_id, "user_id": owner}
        if item_type == "file":
            document.update(
                status="ready", mime_type="image/png",
                storage_path=generate_storage_path(owner, item_id, MimeTypesEnum.png),
            )
        await self.db[f"{item_type}s"].insert_one(document)
        return document

    async def assert_detached(self, container):
        response = await self.request("GET", f"/containers/{container['id']}")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIsNone(response.json()["item_id"])
        self.assertEqual(response.json()["layout"], container["layout"])

    async def test_crud_authentication_owner_scope_and_deletion_leaves_item(self):
        self.assertEqual((await self.request("GET", owner=None)).status_code, 401)
        self.assertEqual((await self.request("POST", owner=None, json={})).status_code, 401)
        self.assertEqual((await self.request("POST", headers={"origin": "http://foreign.test"}, json={})).status_code, 403)
        empty = await self.snapshot()
        self.assertEqual(empty["items"], [])
        self.assertEqual(set(empty["layout_versions"]), set(BREAKPOINTS))

        note = ObjectId()
        await self.db.notes.insert_one({"_id": note, "user_id": OWNER})
        own = await self.create(view="single", item_id=str(note))
        foreign = await self.create(owner=OTHER)
        self.assertNotIn("user_id", own)
        self.assertNotIn("_id", own)
        self.assertEqual([item["id"] for item in (await self.snapshot())["items"]], [own["id"]])
        for method in ("GET", "PATCH", "DELETE"):
            options = {"json": {"title": "Attempt"}} if method == "PATCH" else {}
            for container_id in (foreign["id"], str(ObjectId())):
                self.assertEqual((await self.request(method, f"/containers/{container_id}", **options)).status_code, 404)

        path = f"/containers/{own['id']}"
        self.assertEqual((await self.request("GET", path)).json(), own)
        for fields in ({"type": "file"}, {"view": "table"}, {"layout": {}}, {}):
            self.assertEqual((await self.request("PATCH", path, json=fields)).status_code, 422)
        response = await self.request("PATCH", path, json={"title": "Review", "item_id": None})
        self.assertEqual((response.status_code, response.json()["item_id"]), (200, None))
        self.assertEqual(response.json()["layout"], own["layout"])
        self.assertGreater(datetime.fromisoformat(response.json()["updated_at"]), datetime.fromisoformat(own["updated_at"]))
        self.assertEqual((await self.request("PATCH", path, json={"item_id": str(note)})).status_code, 200)
        self.assertEqual((await self.request("DELETE", path)).json(), {"deleted": 1})
        self.assertIsNotNone(await self.db.notes.find_one({"_id": note}))
        self.assertEqual((await self.request("DELETE", path)).status_code, 404)
        self.assertEqual((await self.request("GET", "/containers/invalid")).status_code, 422)

    async def test_references_visibility_and_empty_tag_filter_read(self):
        owned_tag, foreign_tag, ready, uploading = (ObjectId() for _ in range(4))
        await self.db.tags.insert_many([{"_id": owned_tag, "user_id": OWNER}, {"_id": foreign_tag, "user_id": OTHER}])
        await self.db.files.insert_many([
            {"_id": ready, "user_id": OWNER, "status": "ready"},
            {"_id": uploading, "user_id": OWNER, "status": "uploading"},
        ])
        for tag in (foreign_tag, ObjectId()):
            response = await self.request("POST", json=await self.create_payload(filter_tags=[str(tag)]))
            self.assertEqual(response.status_code, 400)
        for item, kind, owner in ((uploading, "file", OWNER), (ready, "file", OTHER), (ready, "note", OWNER)):
            response = await self.request("POST", owner=owner, json=await self.create_payload(
                owner=owner, type=kind, view="single", item_id=str(item),
            ))
            self.assertEqual(response.status_code, 404)
        chosen = await self.create(type="file", view="single", item_id=str(ready))
        response = await self.request("PATCH", f"/containers/{chosen['id']}", json={"item_id": str(uploading)})
        self.assertEqual(response.status_code, 404)

        table = await self.create(filter_tags=[str(owned_tag)])
        self.assertEqual(table["filter_match"], "any")
        self.assertEqual(
            (await self.db.containers.find_one({"_id": ObjectId(table["id"])}))["filter_tags"], [owned_tag],
        )
        response = await self.request("PATCH", f"/containers/{table['id']}", json={"filter_tags": [str(foreign_tag)]})
        self.assertEqual(response.status_code, 400)
        await self.db.containers.update_one({"_id": ObjectId(table["id"])}, {"$set": {"filter_tags": []}})
        response = await self.request("GET", f"/containers/{table['id']}")
        self.assertIsNone(response.json()["filter_match"])
        self.assertEqual((await self.db.containers.find_one({"_id": ObjectId(table["id"])}))["filter_match"], "any")

    async def test_supplied_placement_and_limit_concurrent_creates(self):
        first = await self.create(type="event", view="calendar")
        second = await self.create()
        self.assertEqual(first["layout"]["mobile"], {"x": 0, "y": 0, "w": 2, "h": 4})
        for breakpoint in BREAKPOINTS:
            self.assertEqual(second["layout"][breakpoint]["y"], 4)
        for _ in range(MAX_CONTAINERS_PER_USER - 3):
            await self.create()
        payload = await self.create_payload(title="Last")
        responses = await asyncio.gather(*(self.request("POST", json=payload) for _ in range(3)))
        self.assertEqual(sorted(response.status_code for response in responses), [201, 409, 409])
        self.assertEqual(len((await self.snapshot())["items"]), MAX_CONTAINERS_PER_USER)
        await self.create(owner=OTHER)

    async def test_create_requires_current_versions_and_rejects_collisions(self):
        payload = await self.create_payload(layout={
            point: {"x": 18, "y": 90, "w": 1, "h": 1} for point in BREAKPOINTS
        })
        for omit in ("layout", "expected_versions"):
            invalid = {key: value for key, value in payload.items() if key != omit}
            self.assertEqual((await self.request("POST", json=invalid)).status_code, 422)
        responses = await asyncio.gather(self.request("POST", json=payload), self.request("POST", json=payload))
        created, stale = sorted(responses, key=lambda response: response.status_code)
        self.assertEqual(created.status_code, 201, created.text)
        self.assertEqual(created.json()["layout"], payload["layout"])
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(stale.json()["detail"]["code"], "layout_stale")
        latest = await self.snapshot()
        overlap = await self.request("POST", json={**payload, "expected_versions": latest["layout_versions"]})
        self.assertEqual(overlap.status_code, 409)
        self.assertEqual(overlap.json()["detail"]["code"], "layout_overlap")
        self.assertEqual(await self.snapshot(), latest)

    async def test_retry_after_uncertain_creation_uses_the_same_id(self):
        insert_one = type(self.db.containers).insert_one
        attempted_ids = []

        for applied_before_error in (False, True):
            with self.subTest(applied_before_error=applied_before_error):
                async def interrupt(collection, document, **options):
                    attempted_ids.append(str(document["_id"]))
                    if applied_before_error:
                        await insert_one(collection, document, **options)
                    raise AutoReconnect("simulated lost create acknowledgment")

                payload = await self.create_payload(title=f"Study {applied_before_error}")
                with patch.object(type(self.db.containers), "insert_one", new=interrupt):
                    first = await self.request("POST", json=payload)
                self.assertEqual(first.status_code, 503)
                retry = await self.request("POST", json=payload)
                self.assertEqual(retry.status_code, 201, retry.text)
                self.assertEqual(retry.json()["id"], attempted_ids[-1])
        self.assertEqual([item["id"] for item in (await self.snapshot())["items"]], attempted_ids)

    async def test_layout_validation_is_preflighted_and_rejects_foreign_ids(self):
        own = await self.create()
        stationary = await self.create()
        foreign = await self.create(owner=OTHER)
        start = await self.snapshot()
        for changes, status in (
            ([move(own["id"], "desktop", 0, h=901)], 422),
            ([move(own["id"], "desktop", 26_101, h=900)], 422),
            ([move(own["id"], "desktop", 10), move(own["id"], "mobile", 10, w=2)], 422),
            ([move(own["id"], "desktop", 10), move(stationary["id"], "mobile", 0, w=2)], 409),
            ([move(own["id"], "desktop", 10), move(stationary["id"], "mobile", 10, w=27_001)], 422),
            ([move(foreign["id"], "desktop", 10)], 404),
        ):
            with self.subTest(status=status):
                response = await self.save(start, *changes)
                self.assertEqual(response.status_code, status, response.text)
                self.assertEqual(await self.snapshot(), start)

        edge = await self.save(start, move(own["id"], "desktop", 26_100, x=26_999, w=1, h=900),
                               move(stationary["id"], "mobile", 30, x=9, w=15, h=1))
        self.assertEqual(edge.status_code, 200, edge.text)

    async def test_concurrent_layout_versions_are_independent_and_membership_sensitive(self):
        item = await self.create()
        baseline = await self.snapshot()
        independent = await asyncio.gather(
            self.save(baseline, move(item["id"], "desktop", 10)),
            self.save(baseline, move(item["id"], "mobile", 25, w=2)),
        )
        self.assertEqual([response.status_code for response in independent], [200, 200])
        updated = await self.snapshot()
        self.assertEqual(updated["layout_versions"]["tablet"], baseline["layout_versions"]["tablet"])
        same = await asyncio.gather(
            self.save(updated, move(item["id"], "desktop", 14)),
            self.save(updated, move(item["id"], "desktop", 18)),
        )
        self.assertEqual(sorted(response.status_code for response in same), [200, 409])
        stale = next(response for response in same if response.status_code == 409)
        self.assertEqual(stale.json()["detail"]["code"], "layout_stale")
        before_create = await self.snapshot()
        other = await self.create()
        self.assertEqual((await self.save(before_create, move(item["id"], "tablet", 30))).status_code, 409)
        before_delete = await self.snapshot()
        await self.request("DELETE", f"/containers/{other['id']}")
        self.assertEqual((await self.save(before_delete, move(item["id"], "tablet", 30))).status_code, 409)

    async def test_saves_cycle_and_preserves_intentional_gaps(self):
        first, second, third = [await self.create() for _ in range(3)]
        prepared = await self.save(
            await self.snapshot(), move(second["id"], "desktop", 10), move(third["id"], "desktop", 20),
        )
        self.assertEqual(prepared.status_code, 200, prepared.text)
        start = prepared.json()
        response = await self.save(
            start, move(first["id"], "desktop", 10), move(second["id"], "desktop", 20), move(third["id"], "desktop", 0),
        )
        self.assertEqual(response.status_code, 200, response.text)
        saved = response.json()
        for item, y in zip(saved["items"], (10, 20, 0)):
            self.assertEqual(item["layout"]["desktop"]["y"], y)
        self.assertEqual(saved["layout_versions"]["tablet"], start["layout_versions"]["tablet"])
        self.assertEqual(saved["layout_versions"]["mobile"], start["layout_versions"]["mobile"])
        self.assert_collision_free(saved, "desktop")

    async def test_interrupted_temporary_move_is_reported_and_replayed_with_original_guard(self):
        first, second = [await self.create() for _ in range(2)]
        ready = await self.save(
            await self.snapshot(), move(first["id"], "desktop", 0, h=4), move(second["id"], "desktop", 8, h=4),
        )
        self.assertEqual(ready.status_code, 200, ready.text)
        initial = ready.json()
        swap = (move(first["id"], "desktop", 8, h=4), move(second["id"], "desktop", 0, h=4))
        original_update = type(self.db.containers).update_one

        for applied_before_error in (False, True):
            with self.subTest(applied_before_error=applied_before_error):
                attempts = 0

                async def interrupt(collection, selector, update, **kwargs):
                    nonlocal attempts
                    attempts += 1
                    if attempts == 2:
                        if applied_before_error:
                            await original_update(collection, selector, update, **kwargs)
                        raise AutoReconnect("simulated lost layout acknowledgment")
                    return await original_update(collection, selector, update, **kwargs)

                with patch.object(type(self.db.containers), "update_one", new=interrupt):
                    interrupted = await self.save(initial, *swap)
                self.assertEqual(interrupted.status_code, 503, interrupted.text)
                detail = interrupted.json()["detail"]
                self.assertEqual([step["phase"] for step in detail["confirmed"]], ["temporary"])
                self.assertEqual(detail["uncertain"]["phase"], "temporary")
                partial = await self.snapshot()
                self.assert_collision_free(partial, "desktop")
                response = await self.save(partial, *swap)
                if not applied_before_error:
                    self.assertEqual(response.status_code, 409, response.text)
                    reconciled = await self.snapshot()
                    self.assert_collision_free(reconciled, "desktop")
                    response = await self.save(reconciled, *swap)
                self.assertEqual(response.status_code, 200, response.text)
                self.assert_collision_free(response.json(), "desktop")
                self.assertEqual([item["layout"]["desktop"]["y"] for item in response.json()["items"]], [8, 0])
                reset = await self.save(
                    response.json(), move(first["id"], "desktop", 0, h=4), move(second["id"], "desktop", 8, h=4),
                )
                self.assertEqual(reset.status_code, 200, reset.text)
                initial = reset.json()

    async def test_individual_item_deletion_detaches_all_supported_types(self):
        with patch.object(file_deletion, "remove_managed_file") as unlink:
            for kind in ("note", "file", "event", "form"):
                with self.subTest(kind=kind):
                    item = await self.add_item(kind)
                    container = await self.create(type=kind, view="single", item_id=str(item["_id"]))
                    response = await self.request("DELETE", f"/{kind}s/{item['_id']}")
                    self.assertEqual(response.status_code, 200, response.text)
                    self.assertEqual(response.json(), {"deleted": 1})
                    await self.assert_detached(container)
            unlink.assert_called_once()

    async def test_mixed_bulk_deletion_preserves_same_id_and_other_owners(self):
        shared = ObjectId()
        kinds = ("note", "file", "event", "form")
        for kind in kinds:
            await self.add_item(kind, shared)
        selected = [await self.create(type=kind, view="single", item_id=str(shared)) for kind in kinds]
        foreign_item = await self.add_item("note", owner=OTHER)
        foreign = await self.create(owner=OTHER, view="single", item_id=str(foreign_item["_id"]))
        # A stale foreign reference must never be selected by an owner-scoped cleanup.
        await self.db.containers.update_one({"_id": ObjectId(foreign["id"])}, {"$set": {"item_id": shared}})
        response = await self.request("POST", "/bulk/delete", json={"items": [{"type": "note", "id": str(shared)}]})
        self.assertEqual(response.json(), {"deleted": 1, "skipped": 0})
        await self.assert_detached(selected[0])
        for container in selected[1:]:
            self.assertEqual(
                (await self.request("GET", f"/containers/{container['id']}")).json()["item_id"], str(shared),
            )
        with patch.object(file_deletion, "remove_managed_file"):
            response = await self.request("POST", "/bulk/delete", json={
                "items": [{"type": kind, "id": str(shared)} for kind in kinds[1:]],
            })
        self.assertEqual(response.json(), {"deleted": 3, "skipped": 0})
        for container in selected[1:]:
            await self.assert_detached(container)
        self.assertEqual((await self.request("GET", f"/containers/{foreign['id']}", owner=OTHER)).json()["item_id"], str(shared))

    async def test_file_recovery_detaches_hidden_item_and_cleanup_failure_is_retryable(self):
        file = await self.add_item("file")
        container = await self.create(type="file", view="single", item_id=str(file["_id"]))
        await self.db.files.update_one({"_id": file["_id"]}, {"$set": {"status": "deleting"}})
        deleted = {**file, "status": "deleting"}
        service = self.app.state.file_deletions
        with (
            patch.object(file_deletion, "clear_item_references", side_effect=AutoReconnect()),
            patch.object(file_deletion, "remove_managed_file") as unlink,
        ):
            async with security.account_lock(OWNER):
                with self.assertRaises(AutoReconnect):
                    await service.recover_file(OWNER, deleted)
            unlink.assert_not_called()
        self.assertIsNotNone(await self.db.files.find_one({"_id": file["_id"]}))
        with patch.object(file_deletion, "remove_managed_file"):
            async with security.account_lock(OWNER):
                self.assertTrue(await service.recover_file(OWNER, deleted))
        await self.assert_detached(container)

    async def test_tag_deletion_preserves_remaining_order_and_resets_the_last_match(self):
        first, middle, last = (ObjectId() for _ in range(3))
        await self.db.tags.insert_many([{"_id": tag, "user_id": OWNER} for tag in (first, middle, last)])
        own = await self.create(filter_tags=[str(last), str(middle), str(first)], filter_match="exact")
        untagged = await self.create(filter_match="none")
        first_delete = await self.request("DELETE", "/tags/", params={"ids": str(middle), "confirm": "true"})
        self.assertEqual(first_delete.json(), {"deleted": 1})
        updated = (await self.request("GET", f"/containers/{own['id']}")).json()
        self.assertEqual((updated["filter_tags"], updated["filter_match"]), ([str(last), str(first)], "exact"))
        final = await self.request("DELETE", "/tags/", params={"ids": [str(first), str(last)], "confirm": "true"})
        self.assertEqual(final.json(), {"deleted": 2})
        raw = await self.db.containers.find_one({"_id": ObjectId(own["id"])})
        self.assertEqual((raw["filter_tags"], raw["filter_match"]), ([], None))
        self.assertEqual((await self.request("GET", f"/containers/{untagged['id']}")).json()["filter_match"], "none")

    async def test_pending_settings_are_settled_before_deleting_refs(self):
        collection_type = type(self.db.containers)
        original_save = collection_type.find_one_and_update
        for target in ("item", "tag"):
            for applied in (False, True):
                with self.subTest(target=target, applied=applied):
                    if target == "item":
                        item = await self.add_item("note")
                        container = await self.create(view="single")
                        changes = {"item_id": str(item["_id"])}
                        path, options = f"/notes/{item['_id']}", {}
                    else:
                        tag = ObjectId()
                        await self.db.tags.insert_one({"_id": tag, "user_id": OWNER})
                        container = await self.create()
                        changes = {"filter_tags": [str(tag)], "filter_match": "all"}
                        path, options = "/tags/", {"params": {"ids": str(tag), "confirm": "true"}}

                    async def interrupt(collection, selector, update, **kwargs):
                        if applied:
                            await original_save(collection, selector, update, **kwargs)
                        raise AutoReconnect("simulated lost settings acknowledgment")

                    with patch.object(collection_type, "find_one_and_update", new=interrupt):
                        write = await self.request("PATCH", f"/containers/{container['id']}", json=changes)
                    self.assertEqual(write.status_code, 503, write.text)
                    pending = container_writes.pending_writes[OWNER]
                    with (
                        patch.object(collection_type, "update_one", side_effect=AutoReconnect()),
                        patch.object(tags.logger, "exception"),
                    ):
                        blocked = await self.request("DELETE", path, **options)
                    self.assertEqual(blocked.status_code, 503, blocked.text)
                    if target == "item":
                        self.assertIsNotNone(await self.db.notes.find_one({"_id": item["_id"]}))
                    else:
                        self.assertIsNotNone(await self.db.tags.find_one({"_id": tag}))
                    if target == "tag":
                        confirmation = await self.request("DELETE", path, params={"ids": str(tag)})
                        self.assertEqual(confirmation.status_code, 409, confirmation.text)
                        self.assertEqual(confirmation.json()["detail"]["by_collection"]["containers"], 1)

                    response = await self.request("DELETE", path, **options)
                    self.assertEqual(response.json(), {"deleted": 1})
                    self.assertNotIn(OWNER, container_writes.pending_writes)
                    late = await self.db.containers.update_one(pending.selector, {"$set": pending.changes})
                    self.assertEqual(late.matched_count, 0)
                    raw = await self.db.containers.find_one({"_id": ObjectId(container["id"])})
                    self.assertIsNone(raw["item_id"])
                    self.assertEqual((raw["filter_tags"], raw["filter_match"]), ([], None))

    async def test_pending_create_is_settled_before_deleting_its_item(self):
        item = await self.add_item("note")
        with patch.object(type(self.db.containers), "insert_one", side_effect=AutoReconnect()):
            response = await self.request("POST", json=await self.create_payload(
                title="Pending", type="note", view="single", item_id=str(item["_id"]),
            ))
        self.assertEqual(response.status_code, 503)
        pending = container_writes.pending_writes[OWNER]
        deleted = await self.request("DELETE", f"/notes/{item['_id']}")
        self.assertEqual(deleted.json(), {"deleted": 1})
        saved = await self.db.containers.find_one({"_id": ObjectId(pending.container.id)})
        self.assertIsNone(saved["item_id"])

    async def test_account_delete_and_demo_reset_purge_only_owned_containers(self):
        foreign = await self.create(owner=OTHER)
        foreign_note = await self.add_item("note", owner=OTHER)
        note = await self.add_item("note")
        await self.create(view="single", item_id=str(note["_id"]))
        async with AsyncClient(
            transport=ASGITransport(app=self.app), base_url="http://test",
            headers={"X-StudyDesk-Request": "1", "cookie": self.cookies[OWNER]},
        ) as client:
            await clear_demo_data(self.db, OWNER, client)
        self.assertEqual(await self.db.containers.count_documents({"user_id": OWNER}), 0)
        self.assertIsNone(await self.db.notes.find_one({"_id": note["_id"]}))
        self.assertIsNotNone(await self.db.users.find_one({"_id": OWNER}))

        own = await self.create()
        with patch.object(type(self.db.containers), "find_one_and_update", side_effect=AutoReconnect()):
            response = await self.request("PATCH", f"/containers/{own['id']}", json={"title": "Pending"})
        self.assertEqual(response.status_code, 503)
        password = "container-test-password"
        await self.db.users.update_one({"_id": OWNER}, {"$set": {"password_hash": await security.hash_password(password)}})
        response = await self.request("DELETE", "/auth/me", json={"password": password})
        self.assertEqual(response.status_code, 204, response.text)
        self.assertNotIn(OWNER, container_writes.pending_writes)
        self.assertIsNone(await self.db.containers.find_one({"_id": ObjectId(own["id"])}))
        self.assertIsNone(await self.db.users.find_one({"_id": OWNER}))
        self.assertIsNotNone(await self.db.containers.find_one({"_id": ObjectId(foreign["id"])}))
        self.assertIsNotNone(await self.db.notes.find_one({"_id": foreign_note["_id"]}))
