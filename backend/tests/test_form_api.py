import os
import unittest
from datetime import datetime, timezone
from secrets import token_hex
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from bson import ObjectId
from httpx import ASGITransport, AsyncClient
from pymongo import AsyncMongoClient
from pymongo.errors import AutoReconnect

with patch.dict(os.environ, {"MONGO_URL": "mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=100"}):
    from main import create_app

from core import accounts, bulk, items, links, search, security, tags
from routers import forms as form_routes, links as link_routes, tags as tag_routes, users as user_routes


NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)
OWNER, OTHER, TAG, FOREIGN_TAG = (ObjectId() for _ in range(4))
LIST_FIELDS = {"id", "title", "tags", "created_at", "updated_at"}
QUESTION = {
    "id": 1, "title": "Ready?", "input_type": "true_false",
    "options": [{"id": 1, "answer": "Yes", "description": None}, {"id": 2, "answer": "No", "description": None}],
    "correct_options": [1],
}
MONGO_PORT = os.getenv("STUDYDESK_INTEGRITY_MONGO_PORT")


def target(item_id, kind="form"):
    return {"id": str(item_id), "type": kind}


@unittest.skipUnless(MONGO_PORT, "Requires disposable MongoDB")
class FormApiTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        port = int(MONGO_PORT)
        self.assertNotIn(port, (27017, 27018), "Use a disposable MongoDB port")
        mongo = AsyncMongoClient(
            f"mongodb://127.0.0.1:{port}/?directConnection=true&serverSelectionTimeoutMS=3000", tz_aware=True,
        )
        self.addAsyncCleanup(mongo.close)
        self.db = mongo[f"studydesk_form_api_{ObjectId()}"]
        self.addAsyncCleanup(mongo.drop_database, self.db.name)
        self.enterContext(patch.dict(os.environ, {
            "JWT_SECRET": token_hex(32), "FRONTEND_ORIGINS": "http://localhost:5173",
            "AUTH_COOKIE_SECURE": "false", "FORWARDED_ALLOW_IPS": "",
            "FILE_STORAGE_ROOT": os.path.realpath(self.enterContext(TemporaryDirectory())),
        }))
        self.enterContext(patch("main.db", self.db))
        for module in (accounts, bulk, items, links, search, tags, link_routes):
            self.enterContext(patch.object(module, "db", self.db))
        for module, name in (
            (form_routes, "forms"), (security, "users"), (user_routes, "users"), (tags, "tags"),
            (tag_routes, "tags"), (links, "links"), (link_routes, "links"),
        ):
            self.enterContext(patch.object(module, f"{name}_collection", self.db[name]))

        self.app = create_app()
        await self.enterAsyncContext(self.app.router.lifespan_context(self.app))
        users = [
            {"_id": oid, "username": name, "email": f"{name}@example.org", "created_at": NOW}
            for oid, name in ((OWNER, "owner"), (OTHER, "other"))
        ]
        await self.db.users.insert_many(users)
        self.cookies = {
            user["_id"]: f"access_token={security.generate_token(user, self.app.state.jwt_secret)}" for user in users
        }
        await self.db.tags.insert_many([
            {"_id": oid, "user_id": owner, "name": name, "color": "#ffffff", "created_at": NOW, "updated_at": NOW}
            for oid, owner, name in ((TAG, OWNER, "Class"), (FOREIGN_TAG, OTHER, "Foreign"))
        ])
        self.client = await self.enterAsyncContext(AsyncClient(
            transport=ASGITransport(app=self.app), base_url="http://test", headers={"X-StudyDesk-Request": "1"},
        ))

    async def request(self, method, path, *, owner=OWNER, **kwargs):
        headers = {"cookie": self.cookies[owner]} if owner is not None else {}
        return await self.client.request(method, path, headers=headers, **kwargs)

    async def add_item(self, *, kind="form", title="Review", owner=OWNER, item_id=None, tags=(), **extra):
        doc = {
            "_id": item_id or ObjectId(), "user_id": owner, "title": title, "tags": list(tags),
            "created_at": NOW, "updated_at": NOW,
            **({"questions": [], "questions_version": 1} if kind == "form" else {"content": ""}),
            **extra,
        }
        await self.db[f"{kind}s"].insert_one(doc)
        return doc["_id"]

    async def add_response(self, form_id, owner=OWNER):
        doc = {"form_id": form_id, "user_id": owner, "answers": [], "score": 0, "created_at": NOW}
        await self.db.form_responses.insert_one(doc)
        return doc

    async def add_link(self, form_id, note_id, owner=OWNER):
        result = await self.request("POST", "/links/", owner=owner, json={
            "item_a_type": "form", "item_a_id": str(form_id), "item_b_type": "note", "item_b_id": str(note_id),
        })
        self.assertEqual(result.status_code, 201, result.text)
        return ObjectId(result.json()["id"])

    async def test_create_and_read_empty_forms(self):
        empty = await self.request("GET", "/forms/")
        self.assertEqual((empty.status_code, empty.json(), empty.headers["x-has-more"]), (200, [], "false"))
        for questions in ({}, {"questions": []}):
            created = await self.request("POST", "/forms/", json={
                "title": "Quiz", "description": "Review", "tags": [str(TAG)], "time_to_finish": 90, **questions,
            })
            self.assertEqual(created.status_code, 201, created.text)
            self.assertEqual(set(created.json()), {"inserted_id"})
            form_id = ObjectId(created.json()["inserted_id"])
            stored = await self.db.forms.find_one({"_id": form_id})
            self.assertEqual((stored["user_id"], stored["tags"]), (OWNER, [TAG]))
            self.assertEqual((stored["questions"], stored["questions_version"]), ([], 1))
            detail = await self.request("GET", f"/forms/{form_id}")
            self.assertEqual(detail.status_code, 200, detail.text)
            public = detail.json()
            self.assertEqual(set(public), LIST_FIELDS | {"description", "time_to_finish", "questions", "questions_version"})
            self.assertEqual((public["id"], public["description"], public["time_to_finish"]), (str(form_id), "Review", 90))
            self.assertEqual((public["questions"], public["questions_version"]), ([], 1))

    async def test_invalid_input_authentication_and_ownership(self):
        form_id = await self.add_item(owner=OTHER)
        for method, path, body in (
            ("POST", "/forms/", {"title": "Quiz"}), ("GET", "/forms/", None),
            ("GET", f"/forms/{form_id}", None), ("PATCH", f"/forms/{form_id}", {"title": "New"}),
            ("DELETE", f"/forms/{form_id}", None),
        ):
            response = await self.request(method, path, owner=None, json=body)
            self.assertEqual(response.status_code, 401, response.text)

        for method, body in (("GET", None), ("PATCH", {"tags": [str(FOREIGN_TAG)]}), ("DELETE", None)):
            foreign = await self.request(method, f"/forms/{form_id}", json=body)
            missing = await self.request(method, f"/forms/{ObjectId()}", json=body)
            invalid_id = await self.request(method, "/forms/invalid", json=body)
            self.assertEqual((foreign.status_code, foreign.json()), (404, missing.json()))
            self.assertEqual(missing.status_code, 404)
            self.assertEqual(invalid_id.status_code, 422)

        for extra in (
            {"questions": [QUESTION]}, {"questions": None}, {"questions_version": 8}, {"title": " "},
            {"time_to_finish": 36001}, {"time_to_finish": True}, {"tags": ["invalid"]},
        ):
            response = await self.request("POST", "/forms/", json={"title": "Quiz", **extra})
            self.assertEqual(response.status_code, 422, response.text)
        foreign_tag = await self.request("POST", "/forms/", json={"title": "Quiz", "tags": [str(FOREIGN_TAG)]})
        self.assertEqual(foreign_tag.status_code, 400, foreign_tag.text)
        self.assertEqual(await self.db.forms.count_documents({"user_id": OWNER}), 0)

    async def test_metadata_patch_preserves_questions_version_and_responses(self):
        form_id = await self.add_item(
            questions=[{**QUESTION, "created_at": NOW, "updated_at": NOW}],
            questions_version=4, description="Details", time_to_finish=90, tags=[TAG],
        )
        attempt = await self.add_response(form_id)
        path = f"/forms/{form_id}"
        initial = (await self.request("GET", path)).json()
        for body in ({}, {"title": None}, {"tags": None}, {"questions": []}, {"questions_version": 8}, {"time_to_finish": 0}):
            response = await self.request("PATCH", path, json=body)
            self.assertEqual(response.status_code, 422, response.text)
        rejected = await self.request("PATCH", path, json={"tags": [str(FOREIGN_TAG)]})
        self.assertEqual(rejected.status_code, 400, rejected.text)
        self.assertEqual((await self.request("GET", path)).json(), initial)

        renamed = await self.request("PATCH", path, json={"title": "Renamed"})
        self.assertEqual(renamed.status_code, 200, renamed.text)
        cleared = await self.request("PATCH", path, json={"description": None, "tags": [], "time_to_finish": None})
        self.assertEqual(cleared.status_code, 200, cleared.text)
        for public, expected in ((renamed.json(), ("Details", [str(TAG)], 90)), (cleared.json(), (None, [], None))):
            self.assertEqual((public["description"], public["tags"], public["time_to_finish"]), expected)
            self.assertEqual(public["title"], "Renamed")
            for field in ("id", "questions", "questions_version", "created_at"):
                self.assertEqual(public[field], initial[field])
            self.assertGreater(public["updated_at"], initial["updated_at"])
        self.assertEqual(await self.db.form_responses.find_one({"_id": attempt["_id"]}), attempt)

    async def test_list_filters_and_library_pagination_with_tied_form_and_note(self):
        shared = await self.add_item(title="Exam [1]", tags=[TAG])
        await self.add_item(kind="note", title="Exam [1]", item_id=shared, tags=[TAG])
        other = await self.add_item(title="Exam [2]")
        await self.add_item(title="Exam [1]", owner=OTHER)

        params = {"q": "eXAM [", "limit": 1, "sort": "title", "order": "asc"}
        first = await self.request("GET", "/forms/", params=params)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(first.headers["x-has-more"], "true")
        self.assertEqual(set(first.json()[0]), LIST_FIELDS)
        self.assertEqual(first.json()[0]["id"], str(shared))
        last = await self.request("GET", "/forms/", params={**params, "cursor": first.headers["x-next-cursor"]})
        self.assertEqual(last.status_code, 200, last.text)
        self.assertEqual(last.headers["x-has-more"], "false")
        self.assertNotIn("x-next-cursor", last.headers)
        self.assertEqual([row["id"] for row in last.json()], [str(other)])
        self.assertEqual((await self.request("GET", "/forms/", params={"limit": 101})).status_code, 422)
        filtered = await self.request("GET", "/forms/", params={
            "ids": [str(shared), str(other)], "tags": str(TAG), "match": "exact",
        })
        self.assertEqual(filtered.status_code, 200, filtered.text)
        self.assertEqual([row["id"] for row in filtered.json()], [str(shared)])

        default = await self.request("GET", "/library")
        self.assertEqual(default.status_code, 200, default.text)
        self.assertEqual([row["type"] for row in default.json()["items"]], ["form", "form", "note"])
        form_only = await self.request("GET", "/library", params={
            "collections": "forms", "q": "[1]", "tags": str(TAG), "match": "all",
        })
        self.assertEqual(form_only.status_code, 200, form_only.text)
        self.assertEqual([row["id"] for row in form_only.json()["items"]], [str(shared)])
        for sort in ("updated_at", "title"):
            query = {"limit": 1, "sort": sort}
            expected = [("form", other), ("form", shared), ("note", shared)]
            cursor = None
            for kind, oid in expected:
                page = await self.request("GET", "/library", params=query)
                self.assertEqual(page.status_code, 200, page.text)
                row, = page.json()["items"]
                self.assertEqual(set(row), LIST_FIELDS | {"type"})
                self.assertEqual((row["type"], row["id"]), (kind, str(oid)))
                cursor = page.json()["next_cursor"]
                query["cursor"] = cursor
            self.assertIsNone(cursor)

    async def test_tag_usage_bulk_tags_and_bidirectional_links(self):
        form_id = await self.add_item(title="Chemistry")
        note_id = await self.add_item(kind="note")
        await self.add_item(title="Chemistry", owner=OTHER, tags=[TAG])
        selection = {"items": [target(form_id)]}
        added = await self.request("POST", "/bulk/tags/add", json={**selection, "tags": [str(TAG)]})
        self.assertEqual(added.json(), {"matched": 1, "modified": 1})
        usage = await self.request("GET", f"/tags/{TAG}")
        self.assertEqual(usage.json()["usage"]["by_collection"]["forms"], 1)
        removed = await self.request("POST", "/bulk/tags/remove", json=selection)
        self.assertEqual(removed.json(), {"matched": 1, "modified": 1})
        usage = await self.request("GET", f"/tags/{TAG}")
        self.assertEqual(usage.json()["usage"]["by_collection"]["forms"], 0)

        found = await self.request("GET", "/links/items", params={"q": "chem", "item_type": "form"})
        self.assertEqual(found.json(), [{**target(form_id), "title": "Chemistry"}])
        await self.add_link(form_id, note_id)
        for kind, oid, linked_kind, linked_id in (("form", form_id, "note", note_id), ("note", note_id, "form", form_id)):
            linked = await self.request("GET", f"/links/{kind}/{oid}")
            self.assertEqual([(row["item_type"], row["item_id"]) for row in linked.json()], [(linked_kind, str(linked_id))])
        unlinked = await self.request("POST", "/bulk/links/remove", json=selection)
        self.assertEqual(unlinked.json(), {"deleted": 1})
        self.assertIsNotNone(await self.db.forms.find_one({"_id": form_id}))
        self.assertIsNotNone(await self.db.notes.find_one({"_id": note_id}))

    async def test_individual_and_bulk_deletion_preflight_and_cleanup(self):
        form_id, other_form = await self.add_item(), await self.add_item()
        note_id = await self.add_item(kind="note")
        foreign_form = await self.add_item(owner=OTHER)
        own = await self.add_response(form_id)
        inconsistent = await self.add_response(form_id, owner=OTHER)
        unrelated = await self.add_response(other_form)
        foreign = await self.add_response(foreign_form, owner=OTHER)
        link_id = await self.add_link(form_id, note_id)
        path = f"/forms/{form_id}"
        selection = {"items": [target(note_id, "note"), target(form_id), target(foreign_form), target(ObjectId())]}
        self.assertEqual((await self.request("DELETE", path)).status_code, 409)
        self.assertEqual((await self.request("POST", "/bulk/delete", json=selection)).status_code, 409)
        self.assertIsNotNone(await self.db.notes.find_one({"_id": note_id}))
        self.assertIsNotNone(await self.db.links.find_one({"_id": link_id}))
        self.assertIsNotNone(await self.db.form_responses.find_one({"_id": own["_id"]}))
        await self.db.form_responses.delete_one({"_id": inconsistent["_id"]})

        deleted = await self.request("POST", "/bulk/delete", json=selection)
        self.assertEqual(deleted.json(), {"deleted": 2, "skipped": 2})
        self.assertIsNone(await self.db.forms.find_one({"_id": form_id}))
        self.assertIsNone(await self.db.notes.find_one({"_id": note_id}))
        self.assertIsNone(await self.db.links.find_one({"_id": link_id}))
        self.assertEqual(await self.db.form_responses.find({"user_id": OTHER}).to_list(), [foreign])
        self.assertEqual(await self.db.form_responses.find({"user_id": OWNER}).to_list(), [unrelated])

    async def test_interrupted_form_cleanup_leaves_form_for_retry(self):
        form_id = await self.add_item()
        note_id = await self.add_item(kind="note")
        link_id = await self.add_link(form_id, note_id)
        attempt = await self.add_response(form_id)
        broken_responses = SimpleNamespace(
            find_one=self.db.form_responses.find_one, delete_many=AsyncMock(side_effect=AutoReconnect),
        )
        path = f"/forms/{form_id}"
        selection = {"items": [target(note_id, "note"), target(form_id)]}
        with (
            patch.object(items, "db", {"forms": self.db.forms, "notes": self.db.notes, "form_responses": broken_responses}),
            patch.object(form_routes.logger, "exception"),
            patch.object(bulk.logger, "exception"),
        ):
            failed = await self.request("DELETE", path)
            self.assertEqual(failed.status_code, 503, failed.text)
            self.assertIsNotNone(await self.db.notes.find_one({"_id": note_id}))
            self.assertIsNone(await self.db.links.find_one({"_id": link_id}))
            self.assertIsNotNone(await self.db.form_responses.find_one({"_id": attempt["_id"]}))
            self.assertEqual((await self.request("GET", path)).status_code, 200)

            bulk_failed = await self.request("POST", "/bulk/delete", json=selection)
            self.assertEqual(bulk_failed.status_code, 503, bulk_failed.text)
            self.assertEqual(bulk_failed.json()["detail"]["completed_items"], [target(note_id, "note")])
            self.assertEqual(bulk_failed.json()["detail"]["deleted"], 1)

        retry = await self.request("DELETE", path)
        self.assertEqual(retry.json(), {"deleted": 1})
        self.assertEqual((await self.request("GET", path)).status_code, 404)
        self.assertIsNone(await self.db.form_responses.find_one({"_id": attempt["_id"]}))

    async def test_account_delete_preflights_every_batch_before_cleanup(self):
        password = "form test password"
        await self.db.users.update_one({"_id": OWNER}, {"$set": {"password_hash": await security.hash_password(password)}})
        forms = [
            {"_id": ObjectId(), "user_id": OWNER, "title": "Fixture", "tags": [], "created_at": NOW, "updated_at": NOW}
            for _ in range(101)
        ]
        await self.db.forms.insert_many(forms)
        form_id = forms[-1]["_id"]
        foreign_form = await self.add_item(owner=OTHER)
        foreign_note = await self.add_item(kind="note", owner=OTHER)
        foreign_link = await self.add_link(foreign_form, foreign_note, owner=OTHER)
        foreign_response = await self.add_response(foreign_form, owner=OTHER)
        inconsistent = await self.add_response(form_id, owner=OTHER)
        await self.add_response(form_id)
        own_note = await self.add_item(kind="note")
        own_link = await self.add_link(form_id, own_note)

        file_deletions = self.app.state.file_deletions
        with patch.object(file_deletions, "delete_owned_files", wraps=file_deletions.delete_owned_files) as clean_files:
            blocked = await self.request("DELETE", "/auth/me", json={"password": password})
            self.assertEqual(blocked.status_code, 409, blocked.text)
            clean_files.assert_not_awaited()
        self.assertIsNotNone(await self.db.users.find_one({"_id": OWNER}))
        self.assertEqual(await self.db.forms.count_documents({"user_id": OWNER}), 101)
        self.assertIsNotNone(await self.db.links.find_one({"_id": own_link}))
        self.assertEqual(await self.db.form_responses.count_documents({"form_id": form_id}), 2)

        await self.db.form_responses.delete_one({"_id": inconsistent["_id"]})
        with patch.object(accounts, "ensure_form_response_owners", wraps=accounts.ensure_form_response_owners) as preflight:
            retry = await self.request("DELETE", "/auth/me", json={"password": password})
            self.assertEqual(retry.status_code, 204, retry.text)
        self.assertEqual([len(call.args[2]) for call in preflight.await_args_list], [100, 1])
        for collection in ("forms", "form_responses", "links", "notes", "tags"):
            self.assertEqual(await self.db[collection].count_documents({"user_id": OWNER}), 0)
        self.assertIsNone(await self.db.users.find_one({"_id": OWNER}))
        self.assertEqual((await self.request("GET", "/forms/")).status_code, 401)
        self.assertEqual((await self.request("GET", f"/forms/{foreign_form}", owner=OTHER)).status_code, 200)
        self.assertIsNotNone(await self.db.links.find_one({"_id": foreign_link}))
        self.assertIsNotNone(await self.db.form_responses.find_one({"_id": foreign_response["_id"]}))
