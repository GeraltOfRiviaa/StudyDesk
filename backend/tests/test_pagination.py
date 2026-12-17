import base64
import json
import os
import unittest
from datetime import datetime, timedelta, timezone
from secrets import token_hex
from tempfile import TemporaryDirectory
from unittest.mock import patch

from bson import ObjectId
from fastapi import Request
from httpx import ASGITransport, AsyncClient
from pymongo import AsyncMongoClient

with patch.dict(os.environ, {"MONGO_URL": "mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=100"}):
    from main import create_app

from core import search, security, tags
from core.pagination import CursorBoundary, InvalidCursor, cursor_fingerprint, decode_cursor, encode_cursor
from models.users import UserPublic


NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)
OWNER, OTHER = ObjectId(), ObjectId()
TAG_A, TAG_B, TAG_C = (ObjectId(f"abcdef123456789abcdef00{i}") for i in range(3))
COLLECTIONS = {"notes": "note", "files": "file", "events": "event"}


def token(payload):
    return base64.urlsafe_b64encode(json.dumps(payload).encode()).decode()


class CursorCodecTests(unittest.TestCase):
    def test_round_trips_text_and_dates_before_epoch(self):
        item_id = ObjectId()
        fingerprint = cursor_fingerprint(mode="items", owner=str(OWNER))
        for value, text_limit in (("Česká 🚀", 150), (NOW, None), (datetime(1969, 12, 31, tzinfo=timezone.utc), None)):
            with self.subTest(value=value):
                boundary = CursorBoundary(value, item_id, "note")
                self.assertEqual(decode_cursor(
                    encode_cursor(boundary, fingerprint), fingerprint, text_limit=text_limit, item_types={"note"},
                ), boundary)

    def test_rejects_unusable_text_and_dates(self):
        fingerprint = cursor_fingerprint(mode="tags")
        for value, text_limit in (([], 50), ("", 50), ("\ud800", 50), (True, None), (1.5, None), (10**18, None)):
            with self.subTest(value=value):
                payload = {"value": value, "id": str(OWNER), "context": fingerprint, "v": 1}
                with self.assertRaises(InvalidCursor):
                    decode_cursor(token(payload), fingerprint, text_limit=text_limit)


@unittest.skipUnless(os.getenv("STUDYDESK_INTEGRITY_MONGO_PORT"), "Requires disposable MongoDB")
class PaginationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        port = int(os.environ["STUDYDESK_INTEGRITY_MONGO_PORT"])
        if port in (27017, 27018):
            self.fail("Select the published port of a disposable MongoDB instance")
        mongo = AsyncMongoClient(
            f"mongodb://127.0.0.1:{port}/?directConnection=true&serverSelectionTimeoutMS=3000",
            tz_aware=True,
        )
        self.addAsyncCleanup(mongo.close)
        self.db = mongo[f"studydesk_pagination_{ObjectId()}"]
        self.addAsyncCleanup(mongo.drop_database, self.db.name)
        self.enterContext(patch.dict(os.environ, {
            "JWT_SECRET": token_hex(32), "FRONTEND_ORIGINS": "http://localhost:5173",
            "AUTH_COOKIE_SECURE": "false", "FORWARDED_ALLOW_IPS": "",
            "FILE_STORAGE_ROOT": os.path.realpath(self.enterContext(TemporaryDirectory())),
        }))
        self.enterContext(patch("main.db", self.db))
        self.enterContext(patch.object(search, "db", self.db))
        self.enterContext(patch.object(tags, "tags_collection", self.db.tags))
        self.enterContext(patch("routers.tags.tags_collection", self.db.tags))
        app = create_app()

        def test_user(request: Request):
            owner = OTHER if request.headers.get("x-fixture-owner") == "other" else OWNER
            return UserPublic(id=owner, email="owner@example.com", username="owner", created_at=NOW)

        app.dependency_overrides[security.get_current_user] = test_user
        await self.enterAsyncContext(app.router.lifespan_context(app))
        self.client = await self.enterAsyncContext(AsyncClient(transport=ASGITransport(app=app), base_url="http://test"))

        specs = (
            ("Alpha", []), ("alpha", [TAG_A, TAG_B]), ("BETA", [TAG_A]), ("beta", [TAG_B]),
            ("Bravo", [TAG_A, TAG_B, TAG_C]), ("Z [literal]", []),
        )
        self.items = []
        # Reuse the same IDs and sort values across collections to exercise all tie-breakers.
        for collection, kind in COLLECTIONS.items():
            rows = [{
                "_id": ObjectId(f"{i + 0xFA:024x}"), "user_id": OWNER, "title": title,
                "tags": tag_ids, "created_at": NOW + timedelta(milliseconds=i % 3),
                "updated_at": NOW + timedelta(milliseconds=i % 2),
            } for i, (title, tag_ids) in enumerate(specs)]
            if kind == "file":
                for row in rows:
                    row["status"] = "ready"
            self.items.extend({**row, "type": kind} for row in rows)
            await self.db[collection].insert_many([*rows, {
                **rows[0], "_id": ObjectId(), "user_id": OTHER, "title": "Other owner",
            }])
        self.tag_rows = [{
            "_id": ObjectId(), "user_id": OWNER, "name": name, "color": "#335577",
            "created_at": NOW + timedelta(milliseconds=i % 2), "updated_at": NOW,
        } for i, name in enumerate(("Alpha", "alpha", "BETA", "beta", "Bravo"))]
        await self.db.tags.insert_many([*self.tag_rows, {
            **self.tag_rows[0], "_id": ObjectId(), "user_id": OTHER, "name": "Other owner",
        }])

    async def get_page(self, path, **params):
        response = await self.client.get(path, params=params)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    async def test_accent_insensitive_search_across_picker_and_library_routes(self):
        composed = "Dějepis [třída]"
        decomposed = "De\u030cjepis — pozna\u0301mky"
        await self.db.notes.insert_many([
            {"user_id": owner, "title": title, "tags": [], "created_at": NOW, "updated_at": NOW}
            for owner, title in ((OWNER, composed), (OTHER, "Dějepis cizí"))
        ])
        await self.db.events.insert_one({
            "user_id": OWNER, "title": decomposed, "tags": [],
            "created_at": NOW, "updated_at": NOW,
        })
        await self.db.tags.insert_many([
            {"user_id": owner, "name": name, "color": "#335577", "created_at": NOW, "updated_at": NOW}
            for owner, name in ((OWNER, "Čeština"), (OTHER, "Čeština cizí"))
        ])

        first = await self.get_page("/library", q="DEJEPIS", limit=1)
        second = await self.get_page("/library", q="DEJEPIS", limit=1, cursor=first["next_cursor"])
        self.assertEqual({first["items"][0]["title"], second["items"][0]["title"]}, {composed, decomposed})
        self.assertFalse(second["has_more"])
        self.assertEqual((await self.get_page("/library", q="poznámky"))["items"][0]["title"], decomposed)
        literal = await self.get_page("/library", q="[trida]")
        self.assertEqual([item["title"] for item in literal["items"]], [composed])
        self.assertEqual([item["name"] for item in (await self.get_page("/tags/library", q="cestina"))["items"]], ["Čeština"])

        with patch("routers.links.db", self.db):
            response = await self.client.get("/links/items", params={"q": "dejepis"})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual({item["title"] for item in response.json()}, {composed, decomposed})

    async def test_notes_array_pagination_exposes_headers_without_changing_body(self):
        origin = {"Origin": "http://localhost:5173"}
        first = await self.client.get("/notes/", params={"limit": 3}, headers=origin)
        self.assertEqual(first.status_code, 200)
        notes = first.json()
        self.assertIsInstance(notes, list)
        self.assertEqual(len(notes), 3)
        self.assertEqual(first.headers["X-Has-More"], "true")
        self.assertEqual(
            {name.strip().lower() for name in first.headers["access-control-expose-headers"].split(",")},
            {"x-has-more", "x-next-cursor", "retry-after"},
        )
        last = await self.client.get(
            "/notes/", params={"limit": 3, "cursor": first.headers["X-Next-Cursor"]}, headers=origin,
        )
        self.assertEqual(last.status_code, 200)
        self.assertEqual(last.headers["X-Has-More"], "false")
        self.assertNotIn("X-Next-Cursor", last.headers)
        self.assertEqual(len(last.json()), 3)
        self.assertCountEqual(
            [item["id"] for item in notes + last.json()],
            [str(item["_id"]) for item in self.items if item["type"] == "note"],
        )

    async def test_tag_lookup_accepts_100_ids_and_preserves_owner_scope(self):
        own_id = str(self.tag_rows[0]["_id"])
        foreign = await self.db.tags.find_one({"user_id": OTHER})
        origin = {"Origin": "http://localhost:5173"}
        response = await self.client.post(
            "/tags/lookup", json={"ids": [own_id.upper()] * 99 + [str(foreign["_id"])]}, headers=origin,
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual([tag["id"] for tag in response.json()], [own_id])
        empty = await self.client.post("/tags/lookup", json={"ids": []}, headers=origin)
        self.assertEqual((empty.status_code, empty.json()), (200, []))
        for ids in ([own_id] * 101, ["invalid"]):
            rejected = await self.client.post("/tags/lookup", json={"ids": ids}, headers=origin)
            self.assertEqual(rejected.status_code, 422)

    async def walk(self, path, **params):
        result, seen_cursors = [], set()
        for _ in range(30):
            page = await self.get_page(path, **params)
            result.extend(page["items"])
            cursor = page["next_cursor"]
            if not page["has_more"]:
                self.assertIsNone(cursor)
                return result
            self.assertTrue(cursor)
            self.assertNotIn(cursor, seen_cursors)
            seen_cursors.add(cursor)
            params["cursor"] = cursor
        self.fail("Pagination did not terminate")

    async def test_every_sort_direction_and_cross_collection_ties(self):
        for path, text_sort, source in (
            ("/library", "title", self.items), ("/tags/library", "name", self.tag_rows),
        ):
            for sort in (text_sort, "created_at", "updated_at"):
                for order in ("asc", "desc"):
                    with self.subTest(path=path, sort=sort, order=order):
                        reverse = order == "desc"
                        expected = sorted(source, key=lambda row: row["_id"], reverse=reverse)
                        expected.sort(key=lambda row: row.get("type", "tag"))
                        expected.sort(
                            key=lambda row: row[sort].casefold() if sort == text_sort else row[sort],
                            reverse=reverse,
                        )
                        actual = await self.walk(path, sort=sort, order=order, limit=2)
                        self.assertEqual(
                            [(row.get("type", "tag"), row["id"]) for row in actual],
                            [(row.get("type", "tag"), str(row["_id"])) for row in expected],
                        )

    async def test_cursor_validation_and_compatibility(self):
        for path, sort in (("/library", "title"), ("/tags/library", "name"), ("/notes/", "title")):
            source = "/library" if path == "/notes/" else path
            params = {"sort": sort, "q": "a", "limit": 1}
            if path == "/notes/":
                params["collections"] = "notes"
            cursor = (await self.get_page(source, **params))["next_cursor"]
            decoded = json.loads(base64.urlsafe_b64decode(cursor))
            broken = [
                "", "###", token([]), token({}), "A" * 4097, token({"value": "old"}),
                token({**decoded, "v": True}), token({**decoded, "id": "x" * 24}),
                token({**decoded, "value": {"$gt": "a"}}),
                token({**decoded, "type": "unknown"}),
            ]
            # Invalid boundaries never reach either database collection.
            with patch.object(search, "db", None), patch.object(tags, "tags_collection", None):
                for bad in broken:
                    response = await self.client.get(path, params={**params, "cursor": bad})
                    self.assertEqual((response.status_code, response.json()), (422, {"code": "cursor_invalid", "detail": "Invalid cursor"}))
            incompatible = [{"q": "b"}, {"order": "asc"}, {"sort": "created_at"}]
            if path == "/library":
                incompatible.extend([{"collections": "files"}, {"tags": str(TAG_A)}, {"ids": str(OWNER)}])
            for changes in incompatible:
                response = await self.client.get(path, params={**params, "cursor": cursor, **changes})
                self.assertEqual((response.status_code, response.json()), (422, {"code": "cursor_invalid", "detail": "Invalid cursor"}))
            foreign = await self.client.get(path, params={**params, "cursor": cursor}, headers={"x-fixture-owner": "other"})
            self.assertEqual((foreign.status_code, foreign.json()), (422, {"code": "cursor_invalid", "detail": "Invalid cursor"}))
            if path == "/notes/":
                response = await self.client.get(path, params={**params, "cursor": cursor})
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(len(response.json()), 1)
        self.assertEqual((await self.client.get("/tags/library", params={"sort": "tags"})).status_code, 422)

    async def test_tag_sort_walks_ties_and_untagged_rows_in_both_directions(self):
        foreign_tag, missing_tag = ObjectId(), ObjectId()
        await self.db.tags.insert_many([
            {"_id": tag_id, "user_id": owner, "name": name}
            for tag_id, owner, name in (
                (TAG_A, OWNER, "zebra"), (TAG_B, OWNER, "Alpha"), (TAG_C, OWNER, "alpha"),
                (foreign_tag, OTHER, "Aardvark"),
            )
        ])
        shared = {"user_id": OWNER, "title": "CP3 tag sort", "created_at": NOW, "updated_at": NOW}
        first_id, last_id = ObjectId(), ObjectId()
        self.assertLess(first_id, last_id)
        await self.db.notes.insert_many([
            {**shared, "_id": first_id, "tags": [TAG_A, TAG_B]},
            {**shared, "_id": last_id, "tags": [TAG_C, TAG_A]},
            {**shared, "tags": []},
        ])
        await self.db.files.insert_many([
            {**shared, "_id": first_id, "tags": [TAG_C], "status": "ready"},
            {**shared, "_id": last_id, "tags": [foreign_tag, missing_tag], "status": "ready"},
            {**shared, "tags": [TAG_C], "status": "pending"},
        ])
        await self.db.forms.insert_one({**shared, "_id": first_id, "tags": [TAG_A]})
        await self.db.events.insert_one({**shared, "user_id": OTHER, "tags": [TAG_B]})
        for order, expected in (
            ("asc", [("file", first_id), ("note", first_id), ("note", last_id), ("form", first_id)]),
            ("desc", [("form", first_id), ("file", first_id), ("note", last_id), ("note", first_id)]),
        ):
            with self.subTest(order=order):
                params = {"q": shared["title"], "sort": "tags", "order": order, "limit": 1}
                rows = await self.walk("/library", **params)
                self.assertEqual([(row["type"], row["id"]) for row in rows[:4]], [
                    (kind, str(item_id)) for kind, item_id in expected
                ])
                self.assertEqual([row["type"] for row in rows[4:]], ["file", "note"])
                first = await self.get_page("/library", **params)
                cursor = first["next_cursor"]
                for changes in ({"sort": "title"}, {"q": "other"}, {"match": "none"}):
                    response = await self.client.get("/library", params={**params, "cursor": cursor, **changes})
                    self.assertEqual((response.status_code, response.json()), (422, {"code": "cursor_invalid", "detail": "Invalid cursor"}))
                foreign = await self.client.get(
                    "/library", params={**params, "cursor": cursor}, headers={"x-fixture-owner": "other"},
                )
                self.assertEqual(foreign.status_code, 422)
        response = await self.client.get("/notes/", params={"q": shared["title"], "sort": "tags", "order": "desc"})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual([row["id"] for row in response.json()[:2]], [str(last_id), str(first_id)])

    async def test_catalog_projects_existing_descriptions_and_reuses_table_cursor(self):
        base = {"user_id": OWNER, "title": "CP3 catalog", "tags": [], "created_at": NOW, "updated_at": NOW}
        await self.db.notes.insert_one({**base, "description": "legacy field", "content": "full note body"})
        await self.db.files.insert_one({**base, "description": "legacy field", "status": "ready"})
        await self.db.events.insert_one({**base, "description": "Event info", "reminders": [5]})
        await self.db.forms.insert_many([
            {**base, "description": "Form info", "questions": [{"id": 1}]}, {**base, "description": None},
        ])
        params = {"q": base["title"], "order": "asc", "limit": 1}
        table = await self.get_page("/library", **params)
        first, = table["items"]
        self.assertEqual(set(first), {"id", "type", "title", "tags", "created_at", "updated_at"})
        self.assertEqual(await self.get_page("/library", **params, include_description=True), {
            **table, "items": [{**first, "description": "Event info"}],
        })
        collection_type = type(self.db.notes)
        original_aggregate = collection_type.aggregate
        lookups = []

        async def aggregate(collection, pipeline, **options):
            lookups.append(collection.name)
            return await original_aggregate(collection, pipeline, **options)

        with (
            patch.object(collection_type, "aggregate", new=aggregate),
            patch.object(collection_type, "find_one", side_effect=AssertionError("Catalog must use the listing query")),
        ):
            catalog = await self.get_page(
                "/library", **(params | {"limit": 30}), cursor=table["next_cursor"], include_description=True,
            )
        self.assertEqual(len(lookups), 1)
        self.assertIsNone(catalog["next_cursor"])
        self.assertEqual([(row["type"], row.get("description")) for row in catalog["items"]], [
            ("file", None), ("form", "Form info"), ("form", None), ("note", None),
        ])
        for row in catalog["items"]:
            self.assertNotIn("questions", row)
            self.assertNotIn("content", row)
            if row.get("description") is None:
                self.assertNotIn("description", row)

    async def test_normalized_filters_and_effective_cursor_context(self):
        alpha_id, beta_id = (str(row["_id"]) for row in self.items[1:3])
        first = await self.get_page(
            "/library", collections=["events", "forms", "notes"], ids=[alpha_id.upper(), beta_id],
            tags=[str(TAG_B), str(TAG_A).upper(), str(TAG_A)], match="exact", limit=1,
        )
        remaining = await self.get_page(
            "/library", collections=["forms", "notes", "events", "notes"], ids=[beta_id.upper(), alpha_id],
            tags=[str(TAG_A), str(TAG_B).upper()], match="exact", limit=3, cursor=first["next_cursor"],
        )
        self.assertEqual([item["type"] for item in first["items"] + remaining["items"]], ["event", "note"])
        self.assertFalse(remaining["has_more"])

        for match, tag_ids, titles in (
            ("none", [], {"Alpha", "Z [literal]"}),
            ("any", [TAG_A, TAG_B], {"alpha", "BETA", "beta", "Bravo"}),
            ("all", [TAG_A, TAG_B], {"alpha", "Bravo"}),
            ("exact", [TAG_A, TAG_B], {"alpha"}),
        ):
            with self.subTest(match=match):
                page = await self.get_page(
                    "/library", collections=["notes", "forms"], match=match, tags=list(map(str, tag_ids)),
                )
                self.assertEqual({item["title"] for item in page["items"]}, titles)
                self.assertTrue(all(item["type"] == "note" for item in page["items"]))
        literal = await self.get_page("/library", q="[LITERAL]", collections="notes")
        self.assertEqual([item["title"] for item in literal["items"]], ["Z [literal]"])
        self.assertEqual((await self.client.get("/library", params={"match": "all"})).status_code, 400)
        self.assertEqual((await self.client.get("/library", params={"match": "none", "tags": str(TAG_A)})).status_code, 400)
        self.assertEqual((await self.client.get("/library", params={"collections": "unknown"})).status_code, 400)
        self.assertEqual((await self.get_page("/library", collections="forms"))["items"], [])
        self.assertEqual(len((await self.get_page("/library", collections="all"))["items"]), len(self.items))

    async def test_collection_local_paging_matches_reference(self):
        pipeline = search._library_pipeline

        def reference(*args, limit_branches, **kwargs):
            self.assertTrue(limit_branches)
            return pipeline(*args, limit_branches=False, **kwargs)

        for collections in (list(COLLECTIONS), ["forms", "files", "notes"], ["notes"]):
            for order in ("asc", "desc"):
                params = {"collections": collections, "sort": "updated_at", "order": order, "limit": 2}
                for _ in range(15):
                    with patch.object(search, "_library_pipeline", reference):
                        expected = await self.get_page("/library", **params)
                    actual = await self.get_page("/library", **params)
                    self.assertEqual(actual, expected)
                    if not actual["has_more"]:
                        break
                    params["cursor"] = actual["next_cursor"]
                else:
                    self.fail("Pagination did not terminate")
