import asyncio
import os
import unittest
from datetime import datetime, timedelta, timezone
from secrets import token_hex
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, patch

from bson import ObjectId
from httpx import ASGITransport, AsyncClient
from pymongo import AsyncMongoClient
from pymongo.errors import AutoReconnect

with patch.dict(os.environ, {"MONGO_URL": "mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=100"}):
    from main import create_app

from core import accounts, bulk, event_occurrences, events, items, links, search, security, tags
from models.event import EventDB
from models.types import MAX_BSON_INT64, MAX_EVENT_EXCEPTIONS
from routers import links as link_routes, tags as tag_routes, users as user_routes


NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)
ORIGIN = "http://localhost:5173"
OWNER, OTHER, TAG, FOREIGN_TAG = (ObjectId() for _ in range(4))
MONGO_PORT = os.getenv("STUDYDESK_INTEGRITY_MONGO_PORT")
DAILY = {"repetition_type": "daily"}
LIST_FIELDS = {"id", "title", "tags", "created_at", "updated_at"}
OCCURRENCE_FIELDS = {
    "event_id", "occurrence_date", "start_time", "end_time", "title", "description",
    "tags", "timezone", "reminders", "is_repeating",
}


def event_payload(**overrides):
    future = (datetime.now(timezone.utc) + timedelta(days=30)).replace(microsecond=0)
    return {
        "title": "Study group", "start_time": future.isoformat(), "duration_minutes": 60,
        "timezone": "UTC", **overrides,
    }


class EventOpenApiTests(unittest.TestCase):
    def test_event_routes_document_cookie_auth_validation_and_models(self):
        spec = create_app().openapi()
        event_path = "/events/{event_id}"
        exceptions = f"{event_path}/exceptions/{{occurrence_date}}"
        cases = {
            ("post", "/events/"): ("201", "400", "401", "403", "422", "503"),
            ("get", "/events/"): ("200", "400", "401", "422", "503"),
            ("get", "/events/occurrences"): ("200", "400", "401", "422", "503"),
            ("get", event_path): ("200", "401", "404", "422", "503"),
            ("get", f"{event_path}/next-occurrence"): ("200", "401", "404", "422", "503"),
            ("patch", event_path): ("200", "400", "401", "403", "404", "422", "503"),
            ("delete", event_path): ("200", "401", "403", "404", "422", "503"),
            ("put", exceptions): ("200", "401", "403", "404", "422", "503"),
            ("delete", exceptions): ("200", "401", "403", "404", "422", "503"),
        }
        self.assertEqual(spec["components"]["securitySchemes"]["SessionCookie"], {
            "type": "apiKey", "in": "cookie", "name": "access_token",
        })
        for (verb, path), statuses in cases.items():
            with self.subTest(verb=verb, path=path):
                operation = spec["paths"][path][verb]
                self.assertEqual(set(operation["responses"]), set(statuses))
                self.assertEqual(operation["security"], [{"SessionCookie": []}])

        for path in ("/events/", "/events/occurrences"):
            headers = spec["paths"][path]["get"]["responses"]["200"]["headers"]
            self.assertEqual(set(headers), {"X-Has-More", "X-Next-Cursor"})
        params = {param["name"]: param for param in spec["paths"]["/events/occurrences"]["get"]["parameters"]}
        for bound in ("range_start", "range_end"):
            self.assertTrue(params[bound]["required"])
            self.assertEqual(params[bound]["schema"]["format"], "date-time")
        self.assertEqual(params["limit"]["schema"]["maximum"], 250)
        self.assertIn("tags", params)
        self.assertIn("match", params)
        params = {param["name"]: param for param in spec["paths"][exceptions]["put"]["parameters"]}
        self.assertEqual(params["occurrence_date"]["schema"]["format"], "date")

        schemas = spec["components"]["schemas"]
        self.assertEqual(set(schemas["EventOccurrencePublic"]["properties"]), OCCURRENCE_FIELDS)
        self.assertEqual(set(schemas["EventListItem"]["properties"]), LIST_FIELDS)
        self.assertEqual(set(schemas["EventDeleted"]["properties"]), {"deleted"})
        self.assertEqual(set(schemas["EventCreated"]["properties"]), {"inserted_id"})
        self.assertIn("id", schemas["EventPublic"]["properties"])
        self.assertNotIn("duration_minutes", schemas["EventCreate"]["required"])
        for model, field in (("EventCreate", "duration_minutes"), ("EventUpdate", "duration_minutes"),
                             ("EventOccurrencePublic", "end_time")):
            self.assertIn({"type": "null"}, schemas[model]["properties"][field]["anyOf"])
        for name in ("EventCreate", "EventUpdate", "EventPublic"):
            self.assertNotIn("user_id", schemas[name]["properties"])
            self.assertNotIn("_id", schemas[name]["properties"])


@unittest.skipUnless(MONGO_PORT, "Requires disposable MongoDB")
class EventApiTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        port = int(MONGO_PORT)
        self.assertNotIn(port, (27017, 27018), "Use a disposable MongoDB port")
        mongo = AsyncMongoClient(
            f"mongodb://127.0.0.1:{port}/?directConnection=true&serverSelectionTimeoutMS=3000", tz_aware=True,
        )
        self.addAsyncCleanup(mongo.close)
        self.db = mongo[f"studydesk_event_api_{ObjectId()}"]
        self.addAsyncCleanup(mongo.drop_database, self.db.name)
        self.enterContext(patch.dict(os.environ, {
            "JWT_SECRET": token_hex(32), "FRONTEND_ORIGINS": ORIGIN,
            "AUTH_COOKIE_SECURE": "false", "FORWARDED_ALLOW_IPS": "",
            "FILE_STORAGE_ROOT": os.path.realpath(self.enterContext(TemporaryDirectory())),
        }))
        self.enterContext(patch("main.db", self.db))
        for module in (accounts, bulk, items, links, search, link_routes, tags):
            self.enterContext(patch.object(module, "db", self.db))
        for module, name in (
            (events, "events"), (security, "users"), (user_routes, "users"), (tags, "tags"),
            (tag_routes, "tags"), (links, "links"), (link_routes, "links"),
        ):
            self.enterContext(patch.object(module, f"{name}_collection", self.db[name]))

        self.app = create_app()
        await self.enterAsyncContext(self.app.router.lifespan_context(self.app))
        users = [
            {"_id": oid, "username": username, "email": f"{username}@example.org", "created_at": NOW}
            for oid, username in ((OWNER, "event_owner"), (OTHER, "event_other"))
        ]
        await self.db.users.insert_many(users)
        await self.db.tags.insert_many([
            {"_id": oid, "user_id": owner, "name": name, "color": "#ffffff", "created_at": NOW, "updated_at": NOW}
            for oid, owner, name in ((TAG, OWNER, "Class"), (FOREIGN_TAG, OTHER, "Foreign"))
        ])
        self.cookies = {
            user["_id"]: f"access_token={security.generate_token(user, self.app.state.jwt_secret)}" for user in users
        }
        self.client = await self.enterAsyncContext(AsyncClient(
            transport=ASGITransport(app=self.app), base_url="http://test", headers={"X-StudyDesk-Request": "1"},
        ))

    async def request(self, method, path, *, owner=OWNER, headers=None, **options):
        cookie = {"cookie": self.cookies[owner]} if owner is not None else {}
        return await self.client.request(method, path, headers={**cookie, **(headers or {})}, **options)

    async def add_event(self, start="2026-01-05T10:00:00Z", *, event_id=None, owner=OWNER, **fields):
        event = EventDB(
            _id=event_id or ObjectId(), user_id=owner, created_at=NOW, updated_at=NOW,
            **event_payload(start_time=start, **fields),
        )
        await self.db.events.insert_one(event.to_mongo())
        return event.id

    async def occurrence_range(self, start, end, *, owner=OWNER, **params):
        return await self.request("GET", "/events/occurrences", owner=owner, params={
            "range_start": start, "range_end": end, **params,
        })

    async def add_library_item(self, kind, title, *, item_id=None, owner=OWNER, tags=()):
        object_id = ObjectId(item_id)
        document = {
            "_id": object_id, "user_id": owner, "title": title, "tags": list(tags),
            "created_at": NOW, "updated_at": NOW,
        }
        if kind == "file":
            document["status"] = "ready"
        await self.db[f"{kind}s"].insert_one(document)
        return str(object_id)

    async def create_link(self, item_a, item_b, *, owner=OWNER):
        return await self.request("POST", "/links/", owner=owner, json={
            "item_a_type": item_a[0], "item_a_id": item_a[1], "item_b_type": item_b[0], "item_b_id": item_b[1],
        })

    async def test_crud_persists_bson_and_returns_public_json(self):
        payload = event_payload(description="Read chapter 2", repetition=DAILY, tags=[str(TAG).upper()], reminders=[0, 15])
        date = datetime.fromisoformat(payload["start_time"]).date().isoformat()
        payload["exceptions"] = [date]
        created = await self.request("POST", "/events/", json=payload)
        self.assertEqual(created.status_code, 201, created.text)
        event_id = created.json()["inserted_id"]
        path = f"/events/{event_id}"
        document = await self.db.events.find_one({"_id": ObjectId(event_id)})
        self.assertEqual(document["user_id"], OWNER)
        self.assertEqual(document["tags"], [TAG])
        self.assertEqual(document["exceptions"], [date])
        self.assertEqual(document["repetition"], {**DAILY, "target_day": [], "interval": 1, "until": None})

        read = await self.request("GET", path)
        self.assertEqual(read.status_code, 200, read.text)
        body = read.json()
        self.assertEqual(body["id"], event_id)
        self.assertNotIn("user_id", body)
        self.assertNotIn("_id", body)
        self.assertEqual(body["tags"], [str(TAG)])
        self.assertTrue(body["start_time"].endswith("Z"))

        patched = await self.request("PATCH", path, json={"title": "Revised", "description": None, "tags": []})
        self.assertEqual(patched.status_code, 200, patched.text)
        self.assertEqual(patched.json()["title"], "Revised")
        self.assertIsNone(patched.json()["description"])
        self.assertEqual(patched.json()["tags"], [])
        self.assertEqual(patched.json()["exceptions"], [date])
        self.assertEqual(patched.json()["created_at"], body["created_at"])
        self.assertEqual(patched.json()["start_time"], body["start_time"])
        deleted = await self.request("DELETE", path)
        self.assertEqual((deleted.status_code, deleted.json()), (200, {"deleted": 1}))
        self.assertEqual((await self.request("GET", path)).status_code, 404)

    async def test_single_owner_scope_authentication_and_browser_origin(self):
        event_id = await self.add_event(repetition=DAILY)
        path = f"/events/{event_id}"
        exclusion = f"{path}/exceptions/2026-01-05"
        writes = (("PATCH", path, {"json": {"title": "Changed"}}), ("DELETE", path, {}),
                  ("PUT", exclusion, {}), ("DELETE", exclusion, {}))
        for verb, route, options in (("GET", path, {}), *writes):
            with self.subTest(verb=verb, route=route):
                self.assertEqual((await self.request(verb, route, owner=None, **options)).status_code, 401)
                foreign = await self.request(verb, route, owner=OTHER, **options)
                self.assertEqual((foreign.status_code, foreign.json()), (404, {"code": "event_not_found", "detail": "Event not found"}))
        self.assertEqual((await self.request("GET", "/events/", owner=None)).status_code, 401)
        self.assertEqual((await self.request("POST", "/events/", owner=None, json=event_payload())).status_code, 401)
        self.assertEqual((await self.occurrence_range("2026-01-05T00:00Z", "2026-01-06T00:00Z", owner=None)).status_code, 401)
        self.assertEqual((await self.request("GET", "/events/", owner=OTHER)).json(), [])
        refused = await self.request("PUT", exclusion, headers={"origin": "https://unrelated.example"})
        self.assertEqual(refused.status_code, 403)
        self.assertEqual((await self.request("GET", "/events/not-an-id")).status_code, 422)
        self.assertEqual((await self.request("GET", path)).json()["exceptions"], [])

    async def test_tag_assignment_and_start_validation(self):
        for invalid_tags, status in (([str(FOREIGN_TAG)], 400), ([str(ObjectId())], 400),
                                     (["invalid"], 422), ([str(TAG), str(TAG).upper()], 422)):
            with self.subTest(tags=invalid_tags):
                result = await self.request("POST", "/events/", json=event_payload(tags=invalid_tags))
                self.assertEqual(result.status_code, status, result.text)
        for invalid in ({"user_id": str(OWNER)}, {"start_time": "2020-01-02T10:00Z"}, {"title": " "}):
            with self.subTest(payload=invalid):
                result = await self.request("POST", "/events/", json=event_payload(**invalid))
                self.assertEqual(result.status_code, 422, result.text)

        event_id = await self.add_event(tags=[TAG])
        path = f"/events/{event_id}"
        for invalid, status in (({"tags": [str(FOREIGN_TAG)]}, 400), ({"tags": [str(TAG), str(TAG)]}, 422),
                                ({"start_time": "2020-01-02T10:00Z"}, 422), ({}, 422), ({"title": None}, 422)):
            with self.subTest(patch=invalid):
                result = await self.request("PATCH", path, json=invalid)
                self.assertEqual(result.status_code, status, result.text)
        renamed = await self.request("PATCH", path, json={"title": "Historical", "start_time": "2026-01-05T12:00:00+02:00"})
        self.assertEqual(renamed.status_code, 200, renamed.text)
        self.assertEqual(renamed.json()["start_time"], "2026-01-05T10:00:00Z")
        self.assertEqual(renamed.json()["tags"], [str(TAG)])

    async def test_list_filters_and_tied_cursor_are_owner_scoped(self):
        first = await self.add_event(title="Math A", tags=[TAG])
        second = await self.add_event(title="Math B", tags=[TAG])
        await self.add_event(title="Math other", owner=OTHER)
        await self.add_event(title="Math without tags")
        await self.add_event(title="Physics", tags=[TAG])
        params = {"q": "math", "tags": str(TAG), "match": "all", "limit": 1}
        page = await self.request("GET", "/events/", params=params)
        self.assertEqual(page.status_code, 200, page.text)
        self.assertEqual(set(page.json()[0]), LIST_FIELDS)
        self.assertEqual(page.json()[0]["id"], max(first, second))
        self.assertEqual(page.headers["x-has-more"], "true")
        params["cursor"] = page.headers["x-next-cursor"]
        last = await self.request("GET", "/events/", params=params)
        self.assertEqual([row["id"] for row in last.json()], [min(first, second)])
        self.assertEqual(last.headers["x-has-more"], "false")
        self.assertNotIn("x-next-cursor", last.headers)
        self.assertEqual((await self.request("GET", "/events/", owner=OTHER, params=params)).status_code, 422)

    async def test_exclusion_validation_preserves_stale_dates_and_allows_explicit_clearing(self):
        past_id = await self.add_event(repetition=DAILY, exceptions=["2026-01-06"])
        path = f"/events/{past_id}"
        invalid_add = await self.request("PATCH", path, json={"exceptions": ["2026-01-04", "2026-01-06"]})
        self.assertEqual(invalid_add.status_code, 422)
        invalid_create = await self.request("POST", "/events/", json=event_payload(repetition=DAILY, exceptions=["2000-01-01"]))
        self.assertEqual(invalid_create.status_code, 422)

        monthly = await self.request("PATCH", path, json={"repetition": {"repetition_type": "monthly"}})
        self.assertEqual(monthly.status_code, 200, monthly.text)
        self.assertEqual(monthly.json()["exceptions"], ["2026-01-06"])
        self.assertEqual(monthly.json()["repetition"], {"repetition_type": "monthly", "interval": 1, "target_day": [], "until": None})
        self.assertEqual((await self.request("PATCH", path, json={"repetition": None})).status_code, 422)
        restored = await self.request("DELETE", f"{path}/exceptions/2026-01-06")
        self.assertEqual(restored.status_code, 200, restored.text)
        self.assertEqual(restored.json()["exceptions"], [])
        self.assertEqual((await self.request("DELETE", f"{path}/exceptions/2026-01-06")).status_code, 422)

        cleared = await self.request("PATCH", path, json={"repetition": None, "exceptions": []})
        self.assertEqual(cleared.status_code, 200, cleared.text)
        self.assertIsNone(cleared.json()["repetition"])
        self.assertEqual((await self.request("PUT", f"{path}/exceptions/2026-01-05")).status_code, 422)

    async def test_exclude_and_restore_are_idempotent_and_filter_historical_results(self):
        event_id = await self.add_event(repetition=DAILY)
        path = f"/events/{event_id}/exceptions/2026-01-06"
        original_range = ("2026-01-06T00:00Z", "2026-01-07T00:00Z")
        first = await self.request("PUT", path)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(first.json()["exceptions"], ["2026-01-06"])
        changed_at = first.json()["updated_at"]
        self.assertNotEqual(changed_at, "2026-01-01T00:00:00Z")
        again = await self.request("PUT", path)
        self.assertEqual(again.json(), first.json())
        self.assertEqual((await self.occurrence_range(*original_range)).json(), [])
        self.assertEqual((await self.request("PUT", f"/events/{event_id}/exceptions/2026-01-04")).status_code, 422)
        self.assertEqual((await self.request("PUT", f"/events/{event_id}/exceptions/20260106")).status_code, 422)

        restored = await self.request("DELETE", path)
        self.assertEqual(restored.status_code, 200, restored.text)
        self.assertEqual(restored.json()["exceptions"], [])
        self.assertEqual((await self.request("DELETE", path)).json(), restored.json())
        rows = (await self.occurrence_range(*original_range)).json()
        self.assertEqual([row["occurrence_date"] for row in rows], ["2026-01-06"])

    async def test_concurrent_exclusion_mutations_enforce_the_cap_and_preserve_other_fields(self):
        existing = [(NOW.date() + timedelta(days=day)).isoformat() for day in range(MAX_EVENT_EXCEPTIONS - 1)]
        event_id = await self.add_event(start=NOW, repetition=DAILY, exceptions=existing)
        path = f"/events/{event_id}"
        dates = [(NOW.date() + timedelta(days=day)).isoformat() for day in (MAX_EVENT_EXCEPTIONS, MAX_EVENT_EXCEPTIONS + 1)]
        first, second, metadata = await asyncio.gather(
            self.request("PUT", f"{path}/exceptions/{dates[0]}"), self.request("PUT", f"{path}/exceptions/{dates[1]}"),
            self.request("PATCH", path, json={"title": "Concurrent edit"}),
        )
        self.assertEqual(sorted([first.status_code, second.status_code]), [200, 422])
        self.assertEqual(metadata.status_code, 200, metadata.text)
        saved = (await self.request("GET", path)).json()
        self.assertEqual(len(saved["exceptions"]), MAX_EVENT_EXCEPTIONS)
        self.assertEqual(len(set(saved["exceptions"])), MAX_EVENT_EXCEPTIONS)
        self.assertEqual(saved["title"], "Concurrent edit")
        added = next(date for date in dates if date in saved["exceptions"])
        self.assertEqual((await self.request("PUT", f"{path}/exceptions/{added}")).json(), saved)

    async def test_occurrence_endpoint_calculates_each_frequency_and_overlapping_events(self):
        single = await self.add_event("2026-01-03T22:00Z", duration_minutes=4320, tags=[TAG], description="Bring notes")
        daily = await self.add_event("2000-01-01T10:00Z", repetition={**DAILY, "until": "2026-01-07"}, exceptions=["2026-01-06"])
        weekly = await self.add_event(repetition={
            "repetition_type": "weekly", "interval": 2, "target_day": ["mo", "we"], "until": "2026-01-21",
        })
        monthly = await self.add_event("2025-12-31T09:00Z", repetition={"repetition_type": "monthly"})
        yearly = await self.add_event("2020-01-15T09:00Z", repetition={"repetition_type": "yearly"})
        await self.add_event(owner=OTHER, repetition=DAILY)
        result = await self.occurrence_range("2026-01-05T00:00Z", "2026-02-02T00:00Z")
        self.assertEqual(result.status_code, 200, result.text)
        grouped = {}
        for row in result.json():
            self.assertEqual(set(row), OCCURRENCE_FIELDS)
            grouped.setdefault(row["event_id"], []).append(row["occurrence_date"])
        self.assertEqual(grouped, {
            single: ["2026-01-03"], daily: ["2026-01-05", "2026-01-07"],
            weekly: ["2026-01-05", "2026-01-07", "2026-01-19", "2026-01-21"],
            monthly: ["2026-01-31"], yearly: ["2026-01-15"],
        })
        starts = [row["start_time"] for row in result.json()]
        self.assertEqual(starts, sorted(starts))
        self.assertEqual(result.json()[0]["description"], "Bring notes")
        self.assertEqual(result.json()[0]["tags"], [str(TAG)])
        self.assertFalse(result.json()[0]["is_repeating"])

        payload = event_payload(timezone="Europe/Prague", reminders=[30])
        future = await self.request("POST", "/events/", json=payload)
        self.assertEqual(future.status_code, 201, future.text)
        start = datetime.fromisoformat(payload["start_time"])
        rows = (await self.occurrence_range(start.isoformat(), (start + timedelta(hours=2)).isoformat())).json()
        self.assertIn((future.json()["inserted_id"], "Europe/Prague", [30]), [
            (row["event_id"], row["timezone"], row["reminders"]) for row in rows
        ])

    async def test_occurrence_range_handles_dst_and_preserves_cutoff_spilling_into_next_utc_day(self):
        spring = await self.add_event("2026-03-28T01:30Z", timezone="Europe/Prague", repetition={
            **DAILY, "until": "2026-03-30",
        })
        fall = await self.add_event("2026-10-24T00:30Z", timezone="Europe/Prague", duration_minutes=120, repetition=DAILY)
        await self.add_event("2026-01-04T08:30Z", timezone="Pacific/Honolulu", duration_minutes=4320, repetition={
            **DAILY, "until": "2026-01-03",
        })
        rows = (await self.occurrence_range("2026-01-06T00:00Z", "2026-01-07T00:00Z")).json()
        self.assertEqual([row["occurrence_date"] for row in rows], ["2026-01-03"])
        rows = (await self.occurrence_range("2026-03-28T00:00Z", "2026-04-01T00:00Z")).json()
        self.assertEqual([(row["event_id"], row["start_time"]) for row in rows], [
            (spring, "2026-03-28T01:30:00Z"), (spring, "2026-03-30T00:30:00Z"),
        ])
        rows = (await self.occurrence_range("2026-10-25T00:00Z", "2026-10-26T00:00Z")).json()
        self.assertEqual([(row["event_id"], row["start_time"], row["end_time"]) for row in rows], [
            (fall, "2026-10-25T00:30:00Z", "2026-10-25T02:30:00Z"),
        ])

    async def test_occurrence_cursor_orders_ties_and_keeps_earlier_overlaps_between_pages(self):
        earlier = await self.add_event("2026-01-05T08:00:00.123Z", duration_minutes=180)
        earlier_tie = await self.add_event("2026-01-05T08:00:00.123Z", duration_minutes=180)
        first = await self.add_event("2026-01-05T10:00:00.123Z")
        second = await self.add_event("2026-01-05T10:00:00.123Z", repetition=DAILY)
        bounds = ("2026-01-05T09:00Z", "2026-01-05T10:00:00.123001Z")
        seen = []
        cursor = None
        first_cursor = None
        for _ in range(5):
            params = {"limit": 1, **({"cursor": cursor} if cursor else {})}
            page = await self.occurrence_range(*bounds, **params)
            self.assertEqual(page.status_code, 200, page.text)
            seen.extend(row["event_id"] for row in page.json())
            self.assertLessEqual(len(seen), 4)
            cursor = page.headers.get("x-next-cursor")
            if first_cursor is None:
                first_cursor = cursor
            self.assertEqual(page.headers["x-has-more"], str(cursor is not None).lower())
            if cursor is None:
                break
        self.assertIsNone(cursor)
        self.assertEqual(seen, sorted([earlier, earlier_tie]) + sorted([first, second]))
        for request in (
            await self.occurrence_range(*bounds, cursor=first_cursor, owner=OTHER),
            await self.occurrence_range(bounds[0], "2026-01-05T10:00:00.123002Z", cursor=first_cursor),
        ):
            self.assertEqual((request.status_code, request.json()), (422, {"code": "cursor_invalid", "detail": "Invalid cursor"}))
        exact = await self.occurrence_range(bounds[0], "2026-01-05T10:00:00.123Z")
        self.assertEqual([row["event_id"] for row in exact.json()], sorted([earlier, earlier_tie]))

    async def test_occurrence_tag_filters_apply_to_candidates_and_page_context(self):
        extra_tag = ObjectId()
        start = "2026-01-05T10:00:00Z"
        exactly = await self.add_event(start, tags=[TAG])
        more = await self.add_event(start, tags=[TAG, extra_tag], repetition=DAILY)
        empty = await self.add_event(start)
        await self.add_event(start, owner=OTHER, tags=[TAG])
        bounds = ("2026-01-05T00:00Z", "2026-01-07T00:00Z")
        for match, tag_ids, expected in (
            ("none", [], [empty]),
            ("any", [str(TAG)], [exactly, more, more]),
            ("all", [str(TAG), str(extra_tag)], [more, more]),
            ("exact", [str(TAG)], [exactly]),
        ):
            response = await self.occurrence_range(*bounds, tags=tag_ids, match=match)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual([row["event_id"] for row in response.json()], expected)
        for filters in ({"tags": [str(TAG)], "match": "none"}, {"match": "any"}):
            self.assertEqual((await self.occurrence_range(*bounds, **filters)).status_code, 400)

        page = await self.occurrence_range(*bounds, tags=[str(TAG)], limit=1)
        cursor = page.headers["X-Next-Cursor"]
        second = await self.occurrence_range(
            *bounds, cursor=cursor, tags=[str(TAG).upper(), str(TAG)], match="any", limit=1,
        )
        self.assertEqual([row["event_id"] for row in second.json()], [more])
        self.assertEqual((await self.occurrence_range(*bounds, cursor=cursor, tags=[str(TAG)], match="all")).status_code, 422)
        self.assertEqual((await self.occurrence_range(*bounds, cursor=cursor)).status_code, 422)

        unfiltered = await self.occurrence_range(*bounds, limit=1)
        next_page = await self.occurrence_range(*bounds, cursor=unfiltered.headers["X-Next-Cursor"], limit=1)
        self.assertEqual(next_page.status_code, 200, next_page.text)
        with patch.object(events, "MAX_RANGE_EVENTS", 1):
            self.assertEqual((await self.occurrence_range(*bounds)).status_code, 422)
            filtered = await self.occurrence_range(*bounds, tags=[str(TAG)], match="exact")
            self.assertEqual([row["event_id"] for row in filtered.json()], [exactly])

    async def test_next_occurrence_reuses_calendar_rules_without_a_calendar_window(self):
        now = datetime(2026, 3, 29, tzinfo=timezone.utc)
        spring = await self.add_event(
            "2026-03-28T02:30:00+01:00", timezone="Europe/Prague", repetition=DAILY,
            exceptions=["2026-03-30"], duration_minutes=45,
        )
        distant = await self.add_event("2025-01-05T10:00:00Z", repetition={"repetition_type": "yearly", "interval": 5})
        future = await self.add_event("2026-03-29T00:00:00Z")
        ongoing = await self.add_event("2026-03-28T23:59:00Z", duration_minutes=120)
        finished = await self.add_event("2026-03-27T10:00:00Z", repetition={**DAILY, "until": "2026-03-28"})
        with patch.object(events, "datetime", wraps=datetime) as clock:
            clock.now.return_value = now
            for event_id, expected in (
                (spring, "2026-03-31T00:30:00Z"),
                (distant, "2030-01-05T10:00:00Z"),
                (future, "2026-03-29T00:00:00Z"),
                (ongoing, None),
                (finished, None),
            ):
                with self.subTest(event_id=event_id):
                    response = await self.request("GET", f"/events/{event_id}/next-occurrence")
                    self.assertEqual(response.status_code, 200, response.text)
                    self.assertEqual(response.headers["cache-control"], "no-store")
                    if expected is None:
                        self.assertIsNone(response.json())
                    else:
                        self.assertEqual(
                            (response.json()["event_id"], response.json()["start_time"]), (event_id, expected),
                        )
            response = await self.request("GET", f"/events/{spring}/next-occurrence", owner=OTHER)
            self.assertEqual(response.status_code, 404)

    async def test_paged_occurrences_leave_the_original_series_and_collections_unchanged(self):
        series_id = await self.add_event(
            "2026-03-28T08:30:00+01:00", timezone="Europe/Prague",
            repetition={**DAILY, "until": "2026-03-31"}, exceptions=["2026-03-29"],
        )
        stored = await self.db.events.find_one({"_id": ObjectId(series_id)})
        collections = set(await self.db.list_collection_names())
        self.assertEqual(stored["start_time"], datetime(2026, 3, 28, 7, 30, tzinfo=timezone.utc))
        self.assertEqual(stored["timezone"], "Europe/Prague")
        self.assertEqual(stored["repetition"]["until"], "2026-03-31")
        self.assertEqual(stored["exceptions"], ["2026-03-29"])

        bounds = ("2026-03-28T00:00:00Z", "2026-04-01T00:00:00Z")
        params = {"limit": 1}
        for date, instant in (
            ("2026-03-28", "2026-03-28T07:30:00Z"),
            ("2026-03-30", "2026-03-30T06:30:00Z"),
            ("2026-03-31", "2026-03-31T06:30:00Z"),
        ):
            page = await self.occurrence_range(*bounds, **params)
            self.assertEqual(page.status_code, 200, page.text)
            self.assertEqual([(row["event_id"], row["occurrence_date"], row["start_time"]) for row in page.json()], [
                (series_id, date, instant),
            ])
            self.assertEqual(page.headers["x-has-more"], str(date != "2026-03-31").lower())
            if date != "2026-03-31":
                params["cursor"] = page.headers["x-next-cursor"]

        self.assertEqual(await self.db.events.count_documents({}), 1)
        self.assertEqual(await self.db.events.find_one({"_id": ObjectId(series_id)}), stored)
        self.assertEqual(set(await self.db.list_collection_names()), collections)

    async def test_occurrence_limits_and_old_candidate_pruning(self):
        bounds = ("2026-01-05T00:00Z", "2026-01-07T00:00Z")
        for start, end in ((bounds[0], bounds[0]), ("2024-01-01T00:00Z", bounds[1]),
                           ("2026-01-05T00:00:00+01:00", bounds[1]), ("2026-01-05T00:00", bounds[1])):
            bad = await self.occurrence_range(start, end)
            self.assertEqual(bad.status_code, 422, bad.text)
        self.assertEqual((await self.occurrence_range(*bounds, limit=251)).status_code, 422)

        await self.add_event("2020-01-01T00:00Z")
        await self.add_event("2020-01-01T00:00Z", repetition={**DAILY, "until": "2020-01-02"})
        await self.add_event("2020-01-01T00:00Z", repetition=DAILY, owner=OTHER)
        active = await self.add_event("2000-01-01T00:00Z", repetition=DAILY)
        with patch.object(events, "MAX_RANGE_EVENTS", 1):
            page = await self.occurrence_range(*bounds)
            self.assertEqual(page.status_code, 200, page.text)
            self.assertEqual([row["event_id"] for row in page.json()], [active, active])
            await self.add_event("2026-01-05T11:00Z")
            capped = await self.occurrence_range(*bounds)
            self.assertEqual(capped.status_code, 422)
            self.assertIn("candidate events", capped.json()["detail"])
        with patch.object(events, "MAX_RANGE_OCCURRENCES", 1):
            capped = await self.occurrence_range(*bounds, limit=1)
            self.assertEqual(capped.status_code, 422)
            self.assertIn("occurrences", capped.json()["detail"])
            self.assertNotIn("x-next-cursor", capped.headers)
        with patch.object(event_occurrences, "MAX_CANDIDATES", 1):
            capped = await self.occurrence_range(*bounds)
            self.assertEqual(capped.status_code, 422)
            self.assertIn("candidates for one event", capped.json()["detail"])

    async def test_omitted_duration_is_stored_as_null_and_can_be_added_changed_and_cleared(self):
        payload = event_payload(reminders=[0, 1440])
        payload.pop("duration_minutes")
        created = await self.request("POST", "/events/", json=payload)
        self.assertEqual(created.status_code, 201, created.text)
        event_id = created.json()["inserted_id"]
        selector = {"_id": ObjectId(event_id)}
        path = f"/events/{event_id}"
        self.assertIsNone((await self.db.events.find_one(selector))["duration_minutes"])
        self.assertIsNone((await self.request("GET", path)).json()["duration_minutes"])
        for fields, duration in (({"duration_minutes": 60}, 60), ({"duration_minutes": 25}, 25),
                                 ({"title": "Point"}, 25), ({"duration_minutes": None}, None)):
            result = await self.request("PATCH", path, json=fields)
            self.assertEqual(result.status_code, 200, result.text)
            self.assertEqual(result.json()["duration_minutes"], duration)
            self.assertEqual((await self.db.events.find_one(selector))["duration_minutes"], duration)
        self.assertEqual((await self.request("PATCH", path, json={"duration_minutes": 0})).status_code, 422)

    async def test_point_query_prunes_old_events_and_pages_lower_bound_ties(self):
        tick = "2026-01-05T10:00:00.123Z"
        repeating = await self.add_event(tick, duration_minutes=None, repetition=DAILY, reminders=[0])
        legacy = await self.add_event(tick, duration_minutes=None)
        await self.db.events.update_one({"_id": ObjectId(legacy)}, {"$unset": {"duration_minutes": ""}})
        overlap = await self.add_event("2026-01-05T09:30Z")
        await self.add_event("2026-01-05T10:00:00.122Z", duration_minutes=None)
        await self.add_event("2020-01-01T10:00Z", duration_minutes=None, repetition={**DAILY, "until": "2020-01-02"})
        upper = "2026-01-05T10:00:00.124Z"
        await self.add_event(upper, duration_minutes=None)

        with patch.object(events, "MAX_RANGE_EVENTS", 3):
            first = await self.occurrence_range(tick, upper, limit=1)
            self.assertEqual(first.status_code, 200, first.text)
            self.assertEqual(first.json()[0]["event_id"], overlap)
            second = await self.occurrence_range(tick, upper, limit=1, cursor=first.headers["x-next-cursor"])
            self.assertEqual(second.status_code, 200, second.text)
            third = await self.occurrence_range(tick, upper, limit=1, cursor=second.headers["x-next-cursor"])
            self.assertEqual(third.status_code, 200, third.text)
            points = second.json() + third.json()
            self.assertEqual([row["event_id"] for row in points], sorted([repeating, legacy]))
            self.assertTrue(all(row["end_time"] is None for row in points))
            self.assertNotIn("x-next-cursor", third.headers)

        between_ticks = await self.occurrence_range("2026-01-05T10:00:00.123001Z", upper)
        self.assertEqual(between_ticks.status_code, 200, between_ticks.text)
        self.assertEqual([row["event_id"] for row in between_ticks.json()], [overlap])

    async def test_occurrence_duration_overflow_is_a_clear_error(self):
        await self.add_event(duration_minutes=MAX_BSON_INT64)
        response = await self.occurrence_range("2026-01-05T00:00Z", "2026-01-06T00:00Z")
        self.assertEqual(response.status_code, 422, response.text)
        self.assertIn("end time is outside", response.json()["detail"])

    async def test_deletion_cleans_both_link_endpoints_and_recovers_from_cleanup_failure(self):
        target = await self.add_event(event_id=ObjectId("222222222222222222222222"), repetition=DAILY)
        earlier = await self.add_event(event_id=ObjectId("111111111111111111111111"))
        later = await self.add_event(event_id=ObjectId("333333333333333333333333"))
        path = f"/events/{target}"
        for a, b in ((target, earlier), (target, later), (earlier, later)):
            link = await self.request("POST", "/links/", json={
                "item_a_type": "event", "item_a_id": a, "item_b_type": "event", "item_b_id": b,
            })
            self.assertEqual(link.status_code, 201, link.text)

        with patch.object(items, "delete_item_links", AsyncMock(side_effect=AutoReconnect("failed cleanup"))):
            failed = await self.request("DELETE", path)
            self.assertEqual(failed.status_code, 503, failed.text)
        self.assertEqual((await self.request("GET", path)).status_code, 200)
        self.assertEqual(await self.db.links.count_documents({"user_id": OWNER}), 3)
        self.assertEqual((await self.request("DELETE", path)).json(), {"deleted": 1})
        remaining = await self.db.links.find({"user_id": OWNER}).to_list()
        self.assertEqual([(str(link["item_a_id"]), str(link["item_b_id"])) for link in remaining], [(earlier, later)])
        self.assertEqual((await self.request("DELETE", path)).status_code, 404)

    async def test_unified_library_pages_event_series_once_and_filters_tied_types(self):
        title = "Review sessions"
        series_id = await self.add_event(title=title, tags=[TAG], repetition=DAILY)
        await self.add_library_item("note", title, item_id=series_id, tags=[TAG])
        file_id = await self.add_library_item("file", title, tags=[TAG])
        form_id = await self.add_library_item("form", title, tags=[TAG])
        await self.add_event(title="Review untagged", repetition=DAILY)
        await self.add_event(title="Physics", tags=[TAG])
        foreign = await self.add_event(title=title, owner=OTHER, tags=[FOREIGN_TAG], repetition=DAILY)
        params = {"q": "rEvIeW", "tags": str(TAG), "match": "all", "sort": "title", "order": "asc", "limit": 1}
        rows = []
        with patch.object(events, "get_occurrences", side_effect=AssertionError("Library should use stored items")):
            for _ in range(4):
                result = await self.request("GET", "/library", params=params)
                self.assertEqual(result.status_code, 200, result.text)
                page = result.json()
                self.assertEqual(len(page["items"]), 1)
                rows.extend(page["items"])
                if not page["has_more"]:
                    break
                params["cursor"] = page["next_cursor"]
            self.assertFalse(page["has_more"])
            self.assertIsNone(page["next_cursor"])
            visible = await self.request("GET", "/library", params={"collections": "events", "q": "Review"})
            self.assertEqual(visible.status_code, 200, visible.text)
            self.assertNotIn(foreign, {item["id"] for item in visible.json()["items"]})

        self.assertEqual([(item["type"], item["id"]) for item in rows], [
            ("event", series_id), ("file", file_id), ("form", form_id), ("note", series_id),
        ])
        self.assertTrue(all(set(item) == LIST_FIELDS | {"type"} for item in rows))

    async def test_bulk_event_tags_usage_and_confirmed_tag_deletion(self):
        event_id = await self.add_event(repetition=DAILY)
        foreign_id = await self.add_event(owner=OTHER, tags=[FOREIGN_TAG])
        selection = {"items": [{"type": "event", "id": event_id}]}
        add = {**selection, "tags": [str(TAG)]}
        assigned = await self.request("POST", "/bulk/tags/add", json=add)
        self.assertEqual((assigned.status_code, assigned.json()), (200, {"matched": 1, "modified": 1}))
        tag = await self.request("GET", f"/tags/{TAG}")
        self.assertEqual(tag.status_code, 200, tag.text)
        self.assertEqual(tag.json()["usage"]["by_collection"]["events"], 1)
        blocked = await self.request("POST", "/bulk/tags/remove", json={
            "items": [*selection["items"], {"type": "event", "id": foreign_id}],
        })
        self.assertEqual(blocked.status_code, 404)
        invalid = await self.request("POST", "/bulk/tags/add", json={**selection, "tags": [str(FOREIGN_TAG)]})
        self.assertEqual(invalid.status_code, 400)
        found = await self.request("GET", "/library", params={"collections": "events", "match": "exact", "tags": str(TAG)})
        self.assertEqual([item["id"] for item in found.json()["items"]], [event_id])

        cleared = await self.request("POST", "/bulk/tags/remove", json=selection)
        self.assertEqual(cleared.json(), {"matched": 1, "modified": 1})
        unused = await self.request("GET", f"/tags/{TAG}")
        self.assertEqual(unused.json()["usage"]["by_collection"]["events"], 0)
        self.assertEqual((await self.request("POST", "/bulk/tags/add", json=add)).status_code, 200)
        warning = await self.request("DELETE", "/tags/", params={"ids": str(TAG)})
        self.assertEqual(warning.status_code, 409)
        self.assertEqual(warning.json()["detail"]["by_collection"]["events"], 1)
        deleted = await self.request("DELETE", "/tags/", params={"ids": str(TAG), "confirm": "true"})
        self.assertEqual((deleted.status_code, deleted.json()), (200, {"deleted": 1}))
        event = await self.request("GET", f"/events/{event_id}")
        self.assertEqual(event.json()["tags"], [])
        self.assertIsNotNone(event.json()["repetition"])
        self.assertEqual((await self.db.events.find_one({"_id": ObjectId(foreign_id)}))["tags"], [FOREIGN_TAG])

    async def test_event_links_search_both_directions_and_survive_exclusion(self):
        event_id = await self.add_event(title="Study series", repetition=DAILY)
        peer = await self.add_event(title="Study event")
        foreign = await self.add_event(title="Study foreign", owner=OTHER)
        source = ("event", event_id)
        targets = [("event", peer)]
        for kind in ("file", "form", "note"):
            targets.append((kind, await self.add_library_item(kind, f"Study {kind}", item_id=event_id)))

        source_path = f"/links/event/{event_id}"
        params = {"q": "study", "source_type": "event", "source_id": event_id}
        candidates = await self.request("GET", "/links/items", params=params)
        self.assertEqual(candidates.status_code, 200, candidates.text)
        self.assertCountEqual([(row["type"], row["id"]) for row in candidates.json()], targets)
        note_search = await self.request("GET", "/links/items", params={
            "q": "series", "item_type": "event", "source_type": "note", "source_id": event_id,
        })
        self.assertEqual(note_search.json(), [{"type": "event", "id": event_id, "title": "Study series"}])
        self.assertEqual((await self.create_link(source, source)).status_code, 422)
        self.assertEqual((await self.create_link(source, ("event", foreign))).status_code, 404)
        self.assertEqual((await self.request("GET", source_path, owner=OTHER)).status_code, 404)

        link_ids = []
        for index, target in enumerate(targets):
            response = await (self.create_link(source, target) if index % 2 else self.create_link(target, source))
            self.assertEqual(response.status_code, 201, response.text)
            link_ids.append(response.json()["id"])
            reverse = await self.request("GET", f"/links/{target[0]}/{target[1]}")
            self.assertEqual([(row["item_type"], row["item_id"]) for row in reverse.json()], [source])

        self.assertEqual((await self.create_link(source, targets[0])).status_code, 409)
        self.assertEqual((await self.request("GET", "/links/items", params=params)).json(), [])
        saved = await self.request("GET", source_path)
        self.assertCountEqual([(row["item_type"], row["item_id"]) for row in saved.json()], targets)
        excluded = await self.request("PUT", f"/events/{event_id}/exceptions/2026-01-05")
        self.assertEqual(excluded.status_code, 200, excluded.text)
        self.assertEqual((await self.request("GET", source_path)).json(), saved.json())
        self.assertEqual((await self.request("DELETE", f"/links/{link_ids[0]}", owner=OTHER)).status_code, 404)
        self.assertEqual((await self.request("DELETE", f"/links/{link_ids[0]}")).json(), {"deleted": 1})
        removed = await self.request("POST", "/bulk/links/remove", json={"items": [{"type": "event", "id": event_id}]})
        self.assertEqual(removed.json(), {"deleted": 3})
        self.assertEqual((await self.request("GET", source_path)).json(), [])
        self.assertEqual((await self.request("GET", f"/events/{event_id}")).json()["exceptions"], ["2026-01-05"])

    async def test_mixed_bulk_delete_removes_an_entire_series_and_preserves_a_same_id_note(self):
        event_id = await self.add_event(repetition=DAILY, exceptions=["2026-01-05"])
        foreign_id = await self.add_event(owner=OTHER, repetition=DAILY)
        note_id = await self.add_library_item("note", "Same ID", item_id=event_id)
        other_note = await self.add_library_item("note", "Selected note")
        form = ("form", await self.add_library_item("form", "Study check"))
        for source in (("event", event_id), ("note", note_id), ("note", other_note)):
            linked = await self.create_link(source, form)
            self.assertEqual(linked.status_code, 201, linked.text)

        deleted = await self.request("POST", "/bulk/delete", json={"items": [
            {"type": "event", "id": event_id}, {"type": "note", "id": other_note}, {"type": "event", "id": foreign_id},
        ]})
        self.assertEqual((deleted.status_code, deleted.json()), (200, {"deleted": 2, "skipped": 1}))
        self.assertEqual((await self.request("GET", f"/events/{event_id}")).status_code, 404)
        self.assertEqual((await self.request("GET", f"/events/{foreign_id}", owner=OTHER)).status_code, 200)
        self.assertIsNotNone(await self.db.notes.find_one({"_id": ObjectId(note_id)}))
        self.assertIsNone(await self.db.notes.find_one({"_id": ObjectId(other_note)}))
        remaining = (await self.request("GET", f"/links/form/{form[1]}")).json()
        self.assertEqual([(row["item_type"], row["item_id"]) for row in remaining], [("note", note_id)])
        occurrences = await self.occurrence_range("2026-01-05T00:00Z", "2026-01-08T00:00Z")
        self.assertEqual((occurrences.status_code, occurrences.json()), (200, []))

    async def test_account_delete_cleans_only_owned_events_and_links(self):
        password = "events account test password"
        await self.db.users.update_one({"_id": OWNER}, {"$set": {"password_hash": await security.hash_password(password)}})
        for owner, tag in ((OWNER, TAG), (OTHER, FOREIGN_TAG)):
            event_id = await self.add_event(owner=owner, repetition=DAILY, tags=[tag])
            note_id = await self.add_library_item("note", "Account cleanup fixture", owner=owner)
            created = await self.create_link(("note", note_id), ("event", event_id), owner=owner)
            self.assertEqual(created.status_code, 201, created.text)

        deleted = await self.request("DELETE", "/auth/me", json={"password": password})
        self.assertEqual(deleted.status_code, 204, deleted.text)
        for collection in ("events", "links", "notes", "tags"):
            self.assertEqual(await self.db[collection].count_documents({"user_id": OWNER}), 0)
            self.assertEqual(await self.db[collection].count_documents({"user_id": OTHER}), 1)
        self.assertEqual((await self.request("GET", "/events/")).status_code, 401)
        self.assertEqual(len((await self.request("GET", "/events/", owner=OTHER)).json()), 1)
