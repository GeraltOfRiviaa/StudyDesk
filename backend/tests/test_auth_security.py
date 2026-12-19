import asyncio
import os
import sys
import unittest
from contextlib import ExitStack, contextmanager, redirect_stderr
from datetime import datetime, timedelta, timezone
from io import StringIO
from secrets import token_hex
from tempfile import TemporaryDirectory
from threading import Event
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import bcrypt
import jwt
from bson import ObjectId
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from httpx import ASGITransport, AsyncClient
from pymongo.errors import DuplicateKeyError
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

# Import the app with a deliberately unreachable database. All fixture writes use in-memory objects.
with patch.dict(os.environ, {"MONGO_URL": "mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=100"}):
    from main import create_app

from core import security
from core.auth_config import AuthLimits, RefillLimit
from core.limiter import AuthLimiter
from routers import bulk, links, notes, tags, users
from seed import main as seed_main, seed_user


SECRET = token_hex(32)
ORIGIN = "http://localhost:5173"
PASSWORD = "fixture-password"
ACCOUNT_ID = ObjectId()
ITEM_ID = ObjectId()
OTHER_ID = ObjectId()


def signup(username="student"):
    return {"username": username, "email": f"{username}@example.com", "password": PASSWORD}


class MemoryUsers:
    def __init__(self):
        password_hash = bcrypt.hashpw(PASSWORD.encode(), bcrypt.gensalt(rounds=4)).decode()
        self.rows = {
            ACCOUNT_ID: {
                "_id": ACCOUNT_ID,
                "email": "student@example.com",
                "username": "student",
                "password_hash": password_hash,
                "created_at": datetime.now(timezone.utc),
            },
            OTHER_ID: {
                "_id": OTHER_ID,
                "email": "passwordless@example.com",
                "username": "passwordless",
                "password_hash": None,
                "created_at": datetime.now(timezone.utc),
            },
        }

    async def find_one(self, query, projection=None, *, collation=None):
        if "$or" in query:
            for alternative in query["$or"]:
                if match := await self.find_one(alternative):
                    return match
            return None
        return next(
            (row.copy() for row in self.rows.values() if all(row.get(key) == value for key, value in query.items())),
            None,
        )

    async def insert_one(self, row):
        user_id = ObjectId()
        self.rows[user_id] = {**row, "_id": user_id}
        return SimpleNamespace(inserted_id=user_id)

    async def update_one(self, query, changes):
        self.rows[query["_id"]].update(changes["$set"])
        return SimpleNamespace(matched_count=1)

    async def delete_data(self, user_id, file_deletions, file_uploads):
        del self.rows[user_id]

    async def find_one_and_update(self, query, changes, **kwargs):
        row = self.rows.get(query["_id"])
        if row is None:
            return None
        onboarding = row.setdefault("onboarding", {})
        if "$addToSet" in changes:
            completed = onboarding.setdefault("completed", [])
            walkthrough = changes["$addToSet"]["onboarding.completed"]
            if walkthrough not in completed:
                completed.append(walkthrough)
        else:
            onboarding["skipped"] = changes["$set"]["onboarding.skipped"]
        return row.copy()


class AuthenticationTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch("main.initialize_indexes", AsyncMock()))
        self.enterContext(patch("main.FileRecoveryService.run_startup", AsyncMock()))
        self.settings = self.enterContext(patch.dict(os.environ, {
            "JWT_SECRET": SECRET,
            "FRONTEND_ORIGINS": ORIGIN,
            "AUTH_COOKIE_SECURE": "false",
            "FORWARDED_ALLOW_IPS": "",
            "FILE_STORAGE_ROOT": os.path.realpath(self.enterContext(TemporaryDirectory())),
        }))
        self.store = MemoryUsers()
        self.enterContext(patch.object(users, "users_collection", self.store))
        self.enterContext(patch.object(security, "users_collection", self.store))
        self.delete_data = self.enterContext(patch.object(users, "delete_account_data", side_effect=self.store.delete_data))

    @contextmanager
    def client(self, *, headers=None, base_url="http://localhost:8000", trusted_hosts=None):
        app = create_app()
        transport = app if trusted_hosts is None else ProxyHeadersMiddleware(app, trusted_hosts=trusted_hosts)
        options = {"client": ("203.0.113.10", 50000)}
        with TestClient(transport, base_url=base_url, headers=headers, **options) as client:
            yield app, client

    def login(self, client, username="student", password=PASSWORD, **kwargs):
        return client.post("/auth/login", data={"username": username, "password": password}, **kwargs)

    def test_startup_rejects_invalid_secrets_without_echoing_them(self):
        for secret in (None, "", "   ", "invalid-secret", "f" * 64, "0123456789abcdef" * 4):
            with self.subTest(secret_present=secret is not None):
                if secret is None:
                    os.environ.pop("JWT_SECRET", None)
                else:
                    os.environ["JWT_SECRET"] = secret
                with self.assertRaisesRegex(RuntimeError, "JWT_SECRET") as failure, self.client():
                    self.fail("The application accepted an invalid JWT secret")
                if secret and secret.strip():
                    self.assertNotIn(secret, str(failure.exception))
        os.environ["JWT_SECRET"] = SECRET
        with self.client() as (_, client):
            self.assertEqual(client.get("/openapi.json").status_code, 200)

    def test_wildcard_origins_and_proxy_trust_are_rejected(self):
        with patch.dict(os.environ, {"FRONTEND_ORIGINS": "*"}), self.assertRaisesRegex(RuntimeError, "FRONTEND_ORIGINS"):
            create_app()
        for proxy in ("*", "0.0.0.0/0", "::/0"):
            with patch.dict(os.environ, {"FORWARDED_ALLOW_IPS": proxy}), self.assertRaisesRegex(RuntimeError, "FORWARDED_ALLOW_IPS"), self.client():
                self.fail("The application trusted every proxy")

    def test_token_claims_algorithm_signature_and_expiration(self):
        now = datetime.now(timezone.utc)
        claims = {"sub": str(ACCOUNT_ID), "exp": now + timedelta(days=7)}
        token = jwt.encode(claims, SECRET, algorithm="HS256")
        invalid_tokens = {
            "malformed": "not-a-jwt",
            "wrong signature": jwt.encode(claims, token_hex(32), algorithm="HS256"),
            "wrong algorithm": jwt.encode(claims, SECRET, algorithm="HS512"),
            "expired": jwt.encode({**claims, "exp": now - timedelta(seconds=1)}, SECRET, algorithm="HS256"),
            "missing expiration": jwt.encode({"sub": str(ACCOUNT_ID)}, SECRET, algorithm="HS256"),
            "invalid expiration": jwt.encode({**claims, "exp": []}, SECRET, algorithm="HS256"),
            "invalid subject": jwt.encode({**claims, "sub": "invalid"}, SECRET, algorithm="HS256"),
        }
        with self.client() as (_, client):
            self.assertEqual(client.get("/auth/user", headers={"Cookie": f"access_token={token}"}).status_code, 200)
            for case, invalid in invalid_tokens.items():
                with self.subTest(case=case):
                    response = client.get("/auth/user", headers={"Cookie": f"access_token={invalid}"})
                    self.assertEqual(response.status_code, 401)
                    self.assertEqual(response.json(), {"code": "invalid_credentials", "detail": "Invalid credentials"})
        with patch.dict(os.environ, {"JWT_SECRET": token_hex(32)}), self.client() as (_, client):
            self.assertEqual(client.get("/auth/user", headers={"Cookie": f"access_token={token}"}).status_code, 401)

    def test_registration_login_and_password_boundaries(self):
        with self.client(headers={"Origin": ORIGIN}) as (_, client):
            for index, password in enumerate(("a" * 72, "é" * 36)):
                with self.subTest(index=index):
                    username = f"boundary{index}"
                    registration = client.post("/auth/register", json={
                        "username": username, "email": f"{username}@example.com", "password": password,
                    })
                    self.assertEqual(registration.status_code, 201)
                    self.assertNotIn("password_hash", registration.json())
                    self.assertEqual(self.login(client, username, password).status_code, 200)
                    self.assertEqual(client.get("/auth/user").json()["username"], username)

            for password in ("a" * 73, "é" * 37):
                response = client.post("/auth/register", json={
                    "username": "oversized", "email": "oversized@example.com", "password": password,
                })
                self.assertEqual(response.status_code, 422)
                self.assertEqual(response.json()["detail"][0]["loc"], ["body", "password"])
                self.assertNotIn("input", response.json()["detail"][0])
                self.assertNotIn(password, response.text)
                self.assertEqual(self.login(client, password=password).status_code, 401)

            self.assertEqual(self.login(client, "passwordless").status_code, 401)

    def test_onboarding_progress_is_account_scoped_and_repeatable(self):
        with self.client(headers={"Origin": ORIGIN}) as (_, client):
            self.assertEqual(client.get("/auth/onboarding").status_code, 401)
            self.assertEqual(client.post("/auth/register", json=signup("newstudent")).status_code, 201)
            self.assertEqual(self.login(client, "newstudent").status_code, 200)
            self.assertEqual(client.get("/auth/onboarding").json(), {"completed": [], "skipped": False})
            self.assertEqual(client.post("/auth/onboarding/complete", json={"walkthrough": "unknown"}).status_code, 422)
            for walkthrough in ["quiz", "note", "quiz"]:
                self.assertEqual(client.post("/auth/onboarding/complete", json={"walkthrough": walkthrough}).status_code, 200)
            self.assertEqual(client.post("/auth/onboarding/skip").json(), {"completed": ["quiz", "note"], "skipped": True})
            self.assertEqual(self.login(client).status_code, 200)
            self.assertEqual(client.get("/auth/onboarding").json(), {"completed": [], "skipped": True})
            self.assertEqual(client.post("/auth/onboarding/complete", json={"walkthrough": "calendar"}).json(),
                             {"completed": ["calendar"], "skipped": True})
            self.assertEqual(self.login(client, "newstudent").status_code, 200)
            self.assertEqual(client.get("/auth/onboarding").json(), {"completed": ["quiz", "note"], "skipped": True})

    def test_password_change_logout_and_deletion(self):
        with self.client(headers={"Origin": ORIGIN}) as (_, client):
            login = self.login(client)
            self.assertEqual(login.status_code, 200)
            original_token = client.cookies["access_token"]
            self.assertIn("Max-Age=604800", login.headers["set-cookie"])
            self.assertIn("HttpOnly", login.headers["set-cookie"])
            self.assertIn("SameSite=lax", login.headers["set-cookie"])
            self.assertNotIn("Secure", login.headers["set-cookie"])
            self.assertNotIn("Domain=", login.headers["set-cookie"])

            for old, new, status in (
                ("é" * 37, "different-password", 400),
                (PASSWORD, "é" * 37, 422),
                (PASSWORD, PASSWORD, 400),
                (PASSWORD, "é" * 36, 200),
            ):
                changed = client.patch("/auth/user/password", json={"old_password": old, "new_password": new})
                self.assertEqual(changed.status_code, status)
            self.assertEqual(self.login(client).status_code, 401)
            self.assertEqual(client.post("/auth/logout").status_code, 200)
            self.assertEqual(client.get("/auth/user").status_code, 401)
            self.assertEqual(client.get("/auth/user", headers={"Cookie": f"access_token={original_token}"}).status_code, 200)

            self.assertEqual(self.login(client, password="é" * 36).status_code, 200)
            oversized = client.request("DELETE", "/auth/me", json={"password": "é" * 37})
            self.assertEqual(oversized.status_code, 400)
            self.delete_data.assert_not_awaited()
            deleted = client.request("DELETE", "/auth/me", json={"password": "é" * 36})
            self.assertEqual(deleted.status_code, 204)
            self.assertIn("Max-Age=0", deleted.headers["set-cookie"])
            self.delete_data.assert_awaited_once()
            self.assertEqual(self.delete_data.await_args.args[0], ACCOUNT_ID)
            self.assertEqual(client.get("/auth/user", headers={"Cookie": f"access_token={original_token}"}).status_code, 401)

    def test_https_cookie_and_disabled_google(self):
        secure = {"FRONTEND_ORIGINS": "https://studio.example.com", "AUTH_COOKIE_SECURE": "true"}
        with patch.dict(os.environ, secure), self.client(
            base_url="https://api.example.com", headers={"Origin": "https://studio.example.com"},
        ) as (_, client):
            login = self.login(client)
            logout = client.post("/auth/logout")
            for response in (login, logout):
                for attribute in ("Path=/", "Secure", "HttpOnly", "SameSite=lax"):
                    self.assertIn(attribute, response.headers["set-cookie"])
                self.assertNotIn("Domain=", response.headers["set-cookie"])
            for path in ("/auth/google/login", "/auth/google/callback"):
                self.assertEqual(client.get(path).status_code, 404)
                self.assertNotIn(path, client.get("/openapi.json").json()["paths"])

    def test_google_state_cookie_uses_app_cookie_policy(self):
        # Mount the disabled router in isolation without contacting Google.
        app = FastAPI()
        app.include_router(users.google_router)
        with patch.dict(os.environ, {"CLIENT_ID": "test-client"}), TestClient(app) as client:
            for secure in (False, True):
                with self.subTest(secure=secure):
                    app.state.auth_cookie_secure = secure
                    response = client.get("/auth/google/login", follow_redirects=False)
                    self.assertEqual(response.status_code, 307)
                    cookie = response.headers["set-cookie"]
                    self.assertTrue(cookie.startswith("oauth_state="))
                    for attribute in ("Max-Age=600", "HttpOnly", "SameSite=lax", "Path=/"):
                        self.assertIn(attribute, cookie)
                    self.assertEqual("Secure" in cookie, secure)

    def test_csrf_and_cors_on_login_rejections(self):
        with self.client() as (_, client):
            foreign = "https://foreign.example.test"
            for headers in ({}, {"Origin": "null"}, {"Origin": foreign, "X-StudyDesk-Request": "1"}):
                rejection = self.login(client, headers=headers)
                self.assertEqual(rejection.status_code, 403)
                self.assertNotIn("access-control-allow-origin", rejection.headers)

            # An ambiguous Origin is rejected while the allowed first value still receives CORS headers.
            ambiguous = self.login(client, headers=[("Origin", ORIGIN), ("Origin", ORIGIN)])
            self.assertEqual(ambiguous.status_code, 403)
            self.assertEqual(ambiguous.headers["access-control-allow-origin"], ORIGIN)
            self.assertEqual(ambiguous.headers["access-control-allow-credentials"], "true")
            self.assertEqual(self.login(client, headers={"X-StudyDesk-Request": "1"}).status_code, 200)
            self.assertEqual(self.login(client, headers={"Referer": f"{ORIGIN}/login"}).status_code, 200)

            for origin, status in ((ORIGIN, 200), (foreign, 400)):
                preflight = client.options("/auth/login", headers={
                    "Origin": origin, "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": "X-StudyDesk-Request,Content-Type",
                })
                self.assertEqual(preflight.status_code, status)
                self.assertEqual(preflight.headers.get("access-control-allow-origin"), ORIGIN if status == 200 else None)

    def test_account_rate_limits_and_cors(self):
        clock = [0.0]
        with self.client(headers={"Origin": ORIGIN}) as (app, client):
            app.state.auth_limiter = AuthLimiter(clock=lambda: clock[0])
            self.assertEqual(self.login(client).status_code, 200)
            for method, path, body in (
                ("PATCH", "/auth/user/password", {"old_password": "incorrect-password", "new_password": "different-password"}),
                ("DELETE", "/auth/me", {"password": "incorrect-password"}),
            ):
                for _ in range(5):
                    self.assertEqual(client.request(method, path, json=body).status_code, 400)
                blocked = client.request(method, path, json=body)
                self.assertEqual(blocked.status_code, 429)
                self.assertEqual(blocked.headers["retry-after"], "300")
                self.assertEqual(blocked.headers["access-control-allow-origin"], ORIGIN)
                self.assertEqual(blocked.headers["access-control-allow-credentials"], "true")
                self.assertIn("Retry-After", blocked.headers["access-control-expose-headers"])
            clock[0] = 300
            self.assertEqual(client.request("DELETE", "/auth/me", json={"password": "wrong"}).status_code, 400)

    def test_login_throttles_existing_and_unknown_usernames_equally(self):
        clock = [0.0]
        with (
            self.client(headers={"Origin": ORIGIN}) as (app, client),
            patch.object(security, "_check_password", return_value=False),
            patch.object(self.store, "find_one", wraps=self.store.find_one) as find,
        ):
            app.state.auth_limiter = AuthLimiter(clock=lambda: clock[0])
            for username in ("student", "unknown"):
                for _ in range(5):
                    response = self.login(client, username, "wrong")
                    self.assertEqual((response.status_code, response.json()), (401, {"code": "login_failed", "detail": "Could not log in the user"}))
                    self.assertNotIn("set-cookie", response.headers)
                limited = self.login(client, username)
                self.assertEqual((limited.status_code, limited.headers["retry-after"]), (429, "15"))
                self.assertEqual(limited.headers["access-control-allow-origin"], ORIGIN)
                self.assertIn("Retry-After", limited.headers["access-control-expose-headers"])
            self.assertEqual(find.await_count, 10)

            clock[0] = 14.2
            self.assertEqual(self.login(client).headers["retry-after"], "1")
            clock[0] = 15
            self.assertEqual(self.login(client, password="wrong").status_code, 401)
            self.assertEqual(self.login(client, "unknown").status_code, 401)

    def test_login_failure_uses_dummy_work_when_real_check_is_unavailable(self):
        self.store.rows[ObjectId()] = {"username": "malformed", "password_hash": "malformed hash"}
        real_hash = self.store.rows[ACCOUNT_ID]["password_hash"]
        with (
            self.client(headers={"Origin": ORIGIN}) as (_, client),
            patch.object(security.bcrypt, "checkpw", wraps=bcrypt.checkpw) as check,
            patch.object(security.bcrypt, "hashpw", wraps=bcrypt.hashpw) as hash_password,
        ):
            for username, password, stored_hashes, expects_dummy_work in (
                ("student", "wrong", [real_hash], False),
                ("missing", "wrong", [], True),
                ("passwordless", "wrong", [], True),
                ("malformed", "wrong", ["malformed hash"], True),
                ("student", "a" * 73, [], True),
            ):
                with self.subTest(username=username, password_length=len(password)):
                    check.reset_mock()
                    hash_password.reset_mock()
                    response = self.login(client, username, password)
                    self.assertEqual((response.status_code, response.json()), (401, {"code": "login_failed", "detail": "Could not log in the user"}))
                    self.assertNotIn("set-cookie", response.headers)
                    self.assertEqual([call.args[1] for call in check.call_args_list], [value.encode() for value in stored_hashes])
                    if expects_dummy_work:
                        hash_password.assert_called_once()
                        _, salt = hash_password.call_args.args
                        self.assertEqual(int(salt.split(b"$")[2]), security.BCRYPT_ROUNDS)
                    else:
                        hash_password.assert_not_called()

    def test_login_normalizes_only_bucket_key_and_ignores_forwarding(self):
        case_variant_id = ObjectId()
        self.store.rows[case_variant_id] = {**self.store.rows[ACCOUNT_ID], "username": "Student", "_id": case_variant_id}
        with self.client(headers={"Origin": ORIGIN}, trusted_hosts="203.0.113.10") as (app, client):
            app.state.auth_limiter = AuthLimiter(clock=lambda: 0.0)
            self.assertEqual(self.login(client).status_code, 200)
            self.assertEqual(self.login(client, " student ").status_code, 401)
            for _ in range(3):
                self.assertEqual(self.login(client, password="wrong").status_code, 401)
            blocked = self.login(client, headers={"X-Forwarded-For": "198.51.100.6", "X-Real-IP": "192.0.2.2"})
            self.assertEqual((blocked.status_code, blocked.headers["retry-after"]), (429, "15"))
            self.assertEqual(self.login(client, "Student").status_code, 200)

    def test_global_login_budget_loads_from_environment_and_rejects_before_lookup(self):
        with (
            patch.dict(os.environ, {"AUTH_LOGIN_GLOBAL_BURST": "1", "AUTH_LOGIN_GLOBAL_REFILL_SECONDS": "100"}),
            self.client(headers={"Origin": ORIGIN}) as (app, client),
            patch.object(self.store, "find_one", wraps=self.store.find_one) as find,
        ):
            app.state.auth_limiter.clock = lambda: 10.0
            self.assertEqual(self.login(client).status_code, 200)
            blocked = self.login(client, "unrelated")
            self.assertEqual((blocked.status_code, blocked.headers["retry-after"]), (429, "100"))
            self.assertEqual(len(app.state.auth_limiter.login_buckets), 1)
            find.assert_awaited_once()

        for value in ("", "0", "-1", "1.5"):
            with self.subTest(value=value), patch.dict(os.environ, {"AUTH_PASSWORD_CONCURRENCY": value}):
                with self.assertRaisesRegex(RuntimeError, "AUTH_PASSWORD_CONCURRENCY"), self.client():
                    self.fail("The application accepted an invalid concurrency limit")

    def test_registration_submission_quota_is_separate_from_login(self):
        clock = [0.0]
        limits = AuthLimits(registration=RefillLimit(2, 10))
        with self.client(headers={"Origin": ORIGIN}) as (app, client):
            app.state.auth_limiter = AuthLimiter(limits, clock=lambda: clock[0])
            for _ in range(2):
                self.assertEqual(client.post("/auth/register", json=signup()).status_code, 409)
            blocked = client.post("/auth/register", json=signup("independent"), headers={"X-Forwarded-For": "198.51.100.7"})
            self.assertEqual((blocked.status_code, blocked.headers["retry-after"]), (429, "10"))
            self.assertEqual(self.login(client).status_code, 200)
            clock[0] = 10
            self.assertEqual(client.post("/auth/register", json=signup()).status_code, 409)

    def test_registration_creation_quota_charges_late_conflicts_and_recovers(self):
        clock = [0.0]
        limits = AuthLimits(account_creation=RefillLimit(1, 180))
        with self.client(headers={"Origin": ORIGIN}) as (app, client):
            app.state.auth_limiter = AuthLimiter(limits, clock=lambda: clock[0])
            self.assertEqual(client.post("/auth/register", json=signup()).status_code, 409)
            conflict = DuplicateKeyError("conflict", 11000, {"keyPattern": {"username": 1}})
            with patch.object(self.store, "insert_one", side_effect=conflict):
                response = client.post("/auth/register", json=signup("racing"))
                self.assertEqual((response.status_code, response.json()["detail"]), (409, "Username already in use"))
            with patch.object(self.store, "find_one", wraps=self.store.find_one) as find:
                for username in ("student", "newstudent"):
                    blocked = client.post("/auth/register", json=signup(username))
                    self.assertEqual((blocked.status_code, blocked.headers["retry-after"]), (429, "180"))
                find.assert_not_awaited()
            clock[0] = 180
            self.assertEqual(client.post("/auth/register", json=signup("newstudent")).status_code, 201)

    def test_existing_write_routes_accept_allowed_browser_origin(self):
        ids = {"id": str(ITEM_ID), "type": "note"}
        now = datetime.now(timezone.utc)
        timestamps = {"_id": ITEM_ID, "created_at": now, "updated_at": now}
        inserted = SimpleNamespace(inserted_id=ITEM_ID)
        deleted = SimpleNamespace(deleted_count=1)
        note_store = SimpleNamespace(
            insert_one=AsyncMock(return_value=inserted),
            find_one_and_update=AsyncMock(return_value={**timestamps, "title": "Edited", "content": "Fixture", "tags": []}),
        )
        tag_store = SimpleNamespace(
            insert_one=AsyncMock(return_value=inserted),
            find_one_and_update=AsyncMock(return_value={**timestamps, "name": "Edited", "color": "#ffffff"}),
            count_documents=AsyncMock(return_value=1),
            delete_many=AsyncMock(return_value=deleted),
        )
        link_store = SimpleNamespace(
            insert_one=AsyncMock(return_value=inserted),
            update_one=AsyncMock(return_value=SimpleNamespace(modified_count=0)),
            delete_one=AsyncMock(return_value=deleted),
        )
        with ExitStack() as stack, self.client(headers={"Origin": ORIGIN}) as (_, client):
            stack.enter_context(patch.object(notes, "notes_collection", note_store))
            stack.enter_context(patch.object(notes, "delete_item", AsyncMock(return_value=1)))
            stack.enter_context(patch.object(notes, "delete_items", AsyncMock(return_value=1)))
            stack.enter_context(patch.object(tags, "tags_collection", tag_store))
            stack.enter_context(patch.object(tags, "delete_owned_tags", AsyncMock(return_value=1)))
            stack.enter_context(patch.object(links, "links_collection", link_store))
            stack.enter_context(patch.object(links, "get_item", new_callable=AsyncMock))
            stack.enter_context(patch.object(links, "link_exists", AsyncMock(return_value=False)))
            for operation, result in (
                ("bulk_delete", {"deleted": 1, "skipped": 0}),
                ("bulk_add_tags", {"matched": 1, "modified": 1}),
                ("bulk_remove_tags", {"matched": 1, "modified": 1}),
                ("bulk_remove_links", {"deleted": 1}),
            ):
                stack.enter_context(patch.object(bulk, operation, AsyncMock(return_value=result)))

            self.assertEqual(self.login(client).status_code, 200)
            for method, path, body, status in (
                ("POST", "/notes/", {"title": "Test", "content": "Fixture", "tags": []}, 201),
                ("PATCH", f"/notes/{ITEM_ID}", {"title": "Edited"}, 200),
                ("DELETE", f"/notes/{ITEM_ID}", None, 200),
                ("DELETE", f"/notes/?ids={ITEM_ID}", None, 200),
                ("POST", "/tags/", {"name": "Test", "color": "#ffffff"}, 201),
                ("PATCH", f"/tags/{ITEM_ID}", {"name": "Edited"}, 200),
                ("DELETE", f"/tags/?ids={ITEM_ID}&confirm=true", None, 200),
                ("POST", "/links/", {"item_a_type": "note", "item_a_id": str(ITEM_ID), "item_b_type": "note", "item_b_id": str(OTHER_ID)}, 201),
                ("DELETE", f"/links/{ITEM_ID}", None, 200),
                ("POST", "/bulk/delete", {"items": [ids]}, 200),
                ("POST", "/bulk/tags/add", {"items": [ids], "tags": [str(OTHER_ID)]}, 200),
                ("POST", "/bulk/tags/remove", {"items": [ids]}, 200),
                ("POST", "/bulk/links/remove", {"items": [ids]}, 200),
                ("PATCH", "/auth/me", {"username": "new-name"}, 200),
            ):
                with self.subTest(path=path):
                    response = client.request(method, path, json=body)
                    self.assertEqual(response.status_code, status, response.text)
                    self.assertEqual(response.headers["access-control-allow-origin"], ORIGIN)
            forbidden = client.post("/notes/", headers={"Origin": "null"}, json={"title": "Test", "content": "Fixture"})
            self.assertEqual(forbidden.status_code, 403)
            note_store.insert_one.assert_awaited_once()


class AuthLimiterTests(unittest.TestCase):
    def test_identifier_flood_preserves_counters_and_reclaims_only_fully_refilled_keys(self):
        clock = [0.0]
        limiter = AuthLimiter(capacity=2, clock=lambda: clock[0])
        for _ in range(5):
            with limiter.login_attempt("first"):
                pass
        first_key, = limiter.login_buckets
        clock[0] = 1
        with limiter.login_attempt("second"):
            pass
        original_keys = set(limiter.login_buckets)
        for index in range(100):
            with self.assertRaises(HTTPException) as failure, limiter.login_attempt(f"random-{index}"):
                self.fail("An active key was evicted")
            self.assertEqual((failure.exception.status_code, failure.exception.headers["Retry-After"]), (429, "15"))
        with self.assertRaises(HTTPException) as failure, limiter.login_attempt("first"):
            self.fail("The flood reset the active username's budget")
        self.assertEqual(failure.exception.headers["Retry-After"], "14")
        self.assertEqual(set(limiter.login_buckets), original_keys)
        self.assertTrue(all(isinstance(key, bytes) and len(key) == 32 for key in original_keys))

        clock[0] = 16
        with limiter.login_attempt("new"):
            self.assertEqual(set(limiter.login_buckets) & original_keys, {first_key})
            self.assertEqual(len(limiter.login_buckets), 2)

    def test_username_and_slot_rejections_do_not_spend_global_login_budget(self):
        limiter = AuthLimiter(AuthLimits(login=RefillLimit(6, 1), password_concurrency=1), clock=lambda: 0.0)
        for _ in range(5):
            with limiter.login_attempt("first"):
                pass
        with self.assertRaises(HTTPException), limiter.login_attempt("first"):
            self.fail("The username should be throttled")
        with limiter.password_work():
            with self.assertRaises(HTTPException) as failure, limiter.login_attempt("second"):
                self.fail("Password work unexpectedly queued")
            self.assertEqual(failure.exception.headers["Retry-After"], "1")
        with limiter.login_attempt("third"):
            self.assertEqual(len(limiter.login_buckets), 2)
        with self.assertRaises(HTTPException), limiter.login_attempt("fourth"):
            self.fail("The global budget should be empty")


class AuthConcurrencyTests(unittest.IsolatedAsyncioTestCase):
    async def test_password_slot_survives_cancellation_and_releases_after_exception(self):
        limiter = AuthLimiter(AuthLimits(password_concurrency=1))
        worker_started = asyncio.Event()
        finish_worker = Event()
        loop = asyncio.get_running_loop()

        def verify(password, hashed):
            loop.call_soon_threadsafe(worker_started.set)
            if not finish_worker.wait(5):
                raise TimeoutError("Test did not release bcrypt work")
            return False

        async def verify_in_slot():
            with limiter.password_work():
                await security.verify_password(PASSWORD, "fixture-hash")

        with patch.object(security, "_check_password", side_effect=verify):
            task = asyncio.create_task(verify_in_slot())
            try:
                await asyncio.wait_for(worker_started.wait(), 5)
                task.cancel()
                await asyncio.sleep(0)
                self.assertFalse(task.done())
                with self.assertRaises(HTTPException) as failure, limiter.login_attempt("another"):
                    self.fail("The cancelled request released its slot before bcrypt finished")
                self.assertEqual(failure.exception.headers["Retry-After"], "1")
            finally:
                finish_worker.set()
                results = await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), 5)
        self.assertIsInstance(results[0], asyncio.CancelledError)

        with patch.object(security, "_check_password", side_effect=RuntimeError("Failed bcrypt")):
            with self.assertRaisesRegex(RuntimeError, "Failed bcrypt"):
                await verify_in_slot()
        with limiter.password_work():
            pass

    async def test_concurrent_signup_reserves_only_one_slot_and_leaves_room_for_login(self):
        with patch.dict(os.environ, {"FRONTEND_ORIGINS": ORIGIN}):
            app = create_app()
        app.state.auth_limiter = AuthLimiter(AuthLimits(account_creation=RefillLimit(2, 180)), clock=lambda: 0.0)
        registered = asyncio.Event()
        finish_hash = asyncio.Event()

        async def hash_password(password):
            registered.set()
            await finish_hash.wait()
            return "fixture-hash"

        store = MemoryUsers()
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test", headers={"Origin": ORIGIN}) as client:
            with (
                patch.object(users, "users_collection", store),
                patch.object(security, "users_collection", store),
                patch.object(users, "hash_password", side_effect=hash_password) as hash_mock,
                patch.object(security, "_check_login_password", return_value=False),
            ):
                first = asyncio.create_task(client.post("/auth/register", json=signup("first")))
                try:
                    await asyncio.wait_for(registered.wait(), 5)
                    response = await client.post("/auth/register", json=signup("second"))
                    self.assertEqual((response.status_code, response.headers["retry-after"]), (429, "1"))
                    other_login = await client.post("/auth/login", data={"username": "student", "password": PASSWORD})
                    self.assertEqual(other_login.status_code, 401)
                finally:
                    finish_hash.set()
                    completed = await asyncio.wait_for(first, 5)
                self.assertEqual(completed.status_code, 201)
                self.assertEqual((await client.post("/auth/register", json=signup("second"))).status_code, 201)
                exhausted = await client.post("/auth/register", json=signup("third"))
                self.assertEqual((exhausted.status_code, exhausted.headers["retry-after"]), (429, "180"))
                self.assertEqual(hash_mock.await_count, 2)


class SeedPasswordTests(unittest.IsolatedAsyncioTestCase):
    async def test_seed_awaits_hash_before_writing_fixture(self):
        users_fixture = MemoryUsers()
        hash_password = AsyncMock(return_value="fixture-hash")
        supplied = token_hex(16)
        user_id, created = await seed_user(
            SimpleNamespace(users=users_fixture), hash_password, datetime.now(timezone.utc), password=supplied,
        )
        self.assertTrue(created)
        hash_password.assert_awaited_once_with(supplied)
        self.assertEqual(users_fixture.rows[user_id]["password_hash"], "fixture-hash")

    async def test_seed_rejects_out_of_range_api_ports(self):
        for port in ("0", "65536"):
            with self.subTest(port=port), patch.object(sys, "argv", ["seed.py", "--dev", "--api-port", port]):
                with redirect_stderr(StringIO()) as stderr, self.assertRaises(SystemExit) as error:
                    await seed_main()
                self.assertEqual(error.exception.code, 2)
                self.assertIn("--api-port must be between 1 and 65535", stderr.getvalue())

    async def test_seed_requires_demo_password_before_database_access(self):
        with patch.object(sys, "argv", ["seed.py", "--dev"]), patch.dict(os.environ, {"STUDYDESK_DEMO_PASSWORD": ""}):
            with self.assertRaisesRegex(SystemExit, "Set STUDYDESK_DEMO_PASSWORD first"):
                await seed_main()
