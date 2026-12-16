import asyncio
import os
import unittest
from datetime import datetime, timedelta, timezone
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

from core import accounts, bulk, form_attempts, form_maintenance, form_responses, items, links, search, security, tags
from models.form_response import FormAttemptSubmit
from routers import forms as form_routes, links as link_routes, tags as tag_routes, users as user_routes
from routers import form_responses as response_routes


NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)
OWNER, OTHER, TAG, FOREIGN_TAG = (ObjectId() for _ in range(4))
LIST_FIELDS = {"id", "title", "tags", "created_at", "updated_at"}
QUESTION = {
    "id": 1, "title": "Ready?", "input_type": "true_false",
    "options": [{"id": 1, "answer": "Yes", "description": None}, {"id": 2, "answer": "No", "description": None}],
    "correct_options": [1],
}
STORED_QUESTION = {**QUESTION, "created_at": NOW, "updated_at": NOW}
MONGO_PORT = os.getenv("STUDYDESK_INTEGRITY_MONGO_PORT")


def target(item_id, kind="form"):
    return {"id": str(item_id), "type": kind}


class FormOpenApiTests(unittest.TestCase):
    def test_forms_openapi_matches_success_and_failure_contracts(self):
        spec = create_app().openapi()
        paths = spec["paths"]
        statuses = {
            ("post", "/forms/"): {"201", "400", "401", "403", "422"},
            ("get", "/forms/"): {"200", "400", "401", "422"},
            ("get", "/forms/{form_id}"): {"200", "401", "404", "422"},
            ("patch", "/forms/{form_id}"): {"200", "400", "401", "403", "404", "422", "503"},
            ("delete", "/forms/{form_id}"): {"200", "401", "403", "404", "409", "422", "503"},
            ("post", "/forms/{form_id}/attempts"): {"201", "401", "403", "404", "409", "422", "503"},
            ("delete", "/forms/{form_id}/attempts/{attempt_id}"): {"204", "401", "403", "404", "422", "503"},
            ("post", "/forms/{form_id}/attempts/{attempt_id}/submit"): {
                "200", "201", "401", "403", "404", "409", "410", "422", "503",
            },
            ("put", "/forms/{form_id}/questions"): {"200", "401", "403", "404", "409", "422", "503"},
            ("get", "/forms/{form_id}/responses"): {"200", "401", "404", "422"},
            ("delete", "/forms/{form_id}/responses"): {"204", "401", "403", "404", "409", "422", "503"},
            ("get", "/forms/{form_id}/responses/{response_id}"): {"200", "401", "404", "422"},
        }
        for (method, path), expected in statuses.items():
            with self.subTest(method=method, path=path):
                responses = paths[path][method]["responses"]
                self.assertEqual(set(responses), expected)
                if "204" in expected:
                    self.assertNotIn("content", responses["204"])
        list_headers = paths["/forms/"]["get"]["responses"]["200"]["headers"]
        self.assertEqual(set(list_headers), {"X-Has-More", "X-Next-Cursor"})
        delete = paths["/forms/{form_id}"]["delete"]["responses"]["200"]
        self.assertEqual(delete["content"]["application/json"]["schema"]["$ref"], "#/components/schemas/FormDeleted")
        schemas = spec["components"]["schemas"]
        self.assertEqual(set(schemas["FormDeleted"]["properties"]), {"deleted"})
        self.assertEqual(set(schemas["AttemptQuestion"]["properties"]), {"id", "title", "input_type", "options"})
        self.assertEqual(set(schemas["AttemptOption"]["properties"]), {"id", "answer", "description"})
        self.assertEqual(set(schemas["FormAttemptSubmit"]["properties"]), {"answers"})
        for name in ("FormListItem", "FormPublic", "FormResultSummary", "FormResult"):
            self.assertIn("id", schemas[name]["properties"])
            self.assertNotIn("_id", schemas[name]["properties"])
            self.assertNotIn("user_id", schemas[name]["properties"])
        self.assertIn("results_revision", schemas["PaginatedFormResults"]["properties"])
        self.assertIn("result_count", schemas["FormConfirmationRequired"]["properties"])
        self.assertIn("results_revision", schemas["FormRevisionConflict"]["properties"])
        detail = schemas["FormValidationError"]["properties"]["detail"]
        self.assertEqual({shape["type"] for shape in detail["anyOf"]}, {"string", "array"})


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
        for module in (accounts, bulk, form_attempts, form_maintenance, form_responses, items, links, search, tags, link_routes):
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

    async def start_attempt(self, form_id, owner=OWNER):
        response = await self.request("POST", f"/forms/{form_id}/attempts", owner=owner)
        self.assertEqual(response.status_code, 201, response.text)
        self.assertEqual(response.headers["cache-control"], "no-store")
        return response.json()

    async def submit_attempt(self, form_id, attempt_id, answers, *, owner=OWNER):
        return await self.request(
            "POST", f"/forms/{form_id}/attempts/{attempt_id}/submit", owner=owner, json={"answers": answers},
        )

    async def replace_questions(self, form_id, version, questions, *, confirm=False, owner=OWNER):
        return await self.request("PUT", f"/forms/{form_id}/questions", owner=owner, json={
            "expected_questions_version": version, "questions": questions, "confirm": confirm,
        })

    async def reset_results(self, form_id, revision, *, owner=OWNER):
        return await self.request(
            "DELETE", f"/forms/{form_id}/responses", owner=owner, params={"expected_results_revision": revision},
        )

    async def test_question_replacement_requires_confirmation_and_preserves_no_op_history(self):
        form_id = await self.add_item(title="Quiz", description="Details", time_to_finish=42, tags=[TAG])
        multi = {
            "id": 5, "title": "Select both", "input_type": "multiple_choice",
            "options": [{"id": 4, "answer": "A"}, {"id": 2, "answer": "B"}], "correct_options": [4, 2],
        }
        authored = [multi, QUESTION]
        initial = await self.replace_questions(form_id, 1, authored)
        self.assertEqual(initial.status_code, 200, initial.text)
        self.assertEqual(initial.json()["questions_version"], 2)
        self.assertEqual([q["id"] for q in initial.json()["questions"]], [5, 1])
        completed = (await self.start_attempt(form_id))["attempt_id"]
        self.assertEqual((await self.submit_attempt(form_id, completed, [])).status_code, 201)
        active = (await self.start_attempt(form_id))["attempt_id"]
        before = await self.db.forms.find_one({"_id": form_id})

        no_op = await self.replace_questions(form_id, 2, [{**multi, "correct_options": [2, 4]}, QUESTION])
        self.assertEqual((no_op.status_code, no_op.json()), (200, initial.json()))
        self.assertEqual(await self.db.forms.find_one({"_id": form_id}), before)
        self.assertIsNotNone(await self.db.form_responses.find_one({"_id": ObjectId(completed)}))
        self.assertIsNotNone(await self.db.form_attempts.find_one({"_id": ObjectId(active)}))

        reordered = [QUESTION, {**multi, "options": list(reversed(multi["options"]))}]
        confirmation = await self.replace_questions(form_id, 2, reordered)
        self.assertEqual(confirmation.status_code, 409, confirmation.text)
        self.assertTrue(confirmation.json()["detail"]["confirmation_required"])
        self.assertEqual(confirmation.json()["detail"]["result_count"], 1)
        self.assertEqual(await self.db.forms.find_one({"_id": form_id}), before)
        self.assertEqual(await self.db.form_responses.count_documents({"form_id": form_id}), 1)
        self.assertEqual(await self.db.form_attempts.count_documents({"form_id": form_id}), 1)

        changed = await self.replace_questions(form_id, 2, reordered, confirm=True)
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual(changed.json()["questions_version"], 3)
        after = await self.db.forms.find_one({"_id": form_id})
        unchanged_question, edited_question = after["questions"]
        self.assertEqual(unchanged_question, before["questions"][1])
        self.assertEqual([option["id"] for option in edited_question["options"]], [2, 4])
        self.assertEqual(edited_question["created_at"], before["questions"][0]["created_at"])
        self.assertGreaterEqual(edited_question["updated_at"], before["questions"][0]["updated_at"])
        self.assertEqual(edited_question["updated_at"], after["updated_at"])
        for field in ("title", "description", "tags", "time_to_finish", "created_at"):
            self.assertEqual(after[field], before[field])
        self.assertEqual(after["results_cleanup"], {"operation": "question_edit", "pending": False})
        self.assertEqual(await self.db.form_responses.count_documents({"form_id": form_id}), 0)
        self.assertEqual(await self.db.form_attempts.count_documents({"form_id": form_id}), 0)

        cleared = await self.replace_questions(form_id, 3, [])
        self.assertEqual((cleared.status_code, cleared.json()["questions_version"], cleared.json()["questions"]), (200, 4, []))
        self.assertEqual((await self.request("POST", f"/forms/{form_id}/attempts")).status_code, 409)

    async def test_question_replacement_validates_input_ownership_and_stale_concurrent_edits(self):
        form_id = await self.add_item()
        foreign = await self.add_item(owner=OTHER)
        self.assertEqual((await self.replace_questions(foreign, 1, [QUESTION])).status_code, 404)
        self.assertEqual((await self.replace_questions(form_id, 1, [], owner=None)).status_code, 401)
        for body in (
            {"expected_questions_version": True, "questions": []},
            {"expected_questions_version": 1, "questions": [QUESTION, QUESTION]},
            {"expected_questions_version": 1, "questions": [{**QUESTION, "correct_options": [3]}]},
            {"expected_questions_version": 1, "questions": [], "confirm": "true"},
        ):
            result = await self.request("PUT", f"/forms/{form_id}/questions", json=body)
            self.assertEqual(result.status_code, 422, result.text)

        results = await asyncio.gather(*(
            self.replace_questions(form_id, 1, [{**QUESTION, "title": title}]) for title in ("First", "Second")
        ))
        self.assertCountEqual([result.status_code for result in results], [200, 409])
        rejected = next(result for result in results if result.status_code == 409)
        self.assertEqual(rejected.json()["detail"]["questions_version"], 2)
        stored = await self.db.forms.find_one({"_id": form_id})
        self.assertEqual((stored["questions_version"], stored["results_revision"]), (2, 1))

    async def test_results_reset_invalidates_attempts_and_only_replays_a_real_reset(self):
        form_id = await self.add_item(questions=[STORED_QUESTION], description="Keep", time_to_finish=90, tags=[TAG])
        foreign_form = await self.add_item(owner=OTHER, questions=[STORED_QUESTION])
        foreign_result = await self.add_response(foreign_form, owner=OTHER)
        edited = await self.replace_questions(form_id, 1, [{**QUESTION, "title": "Edited"}])
        self.assertEqual(edited.status_code, 200, edited.text)
        completed = (await self.start_attempt(form_id))["attempt_id"]
        self.assertEqual((await self.submit_attempt(form_id, completed, [])).status_code, 201)
        active = (await self.start_attempt(form_id))["attempt_id"]
        delayed_attempt = await self.db.form_attempts.find_one({"_id": ObjectId(active)})
        delayed_result = await self.db.form_responses.find_one({"_id": ObjectId(completed)})
        before = await self.db.forms.find_one({"_id": form_id})
        history_path = f"/forms/{form_id}/responses"

        self.assertEqual((await self.reset_results(foreign_form, 0)).status_code, 404)
        self.assertEqual((await self.reset_results(form_id, 0, owner=None)).status_code, 401)
        stale = await self.reset_results(form_id, 0)
        self.assertEqual(stale.status_code, 409, stale.text)
        self.assertEqual(stale.json()["detail"]["results_revision"], 1)
        self.assertEqual(await self.db.form_responses.count_documents({"form_id": form_id}), 1)

        reset = await self.reset_results(form_id, 1)
        self.assertEqual(reset.status_code, 204, reset.text)
        after = await self.db.forms.find_one({"_id": form_id})
        self.assertEqual(after, {**before, "results_revision": 2, "results_cleanup": {
            "operation": "result_reset", "pending": False,
        }})
        self.assertEqual(await self.db.form_responses.count_documents({"form_id": form_id}), 0)
        self.assertEqual(await self.db.form_attempts.count_documents({"form_id": form_id}), 0)
        self.assertEqual((await self.submit_attempt(form_id, active, [])).status_code, 404)
        self.assertEqual((await self.submit_attempt(form_id, completed, [])).status_code, 404)
        self.assertIsNotNone(await self.db.form_responses.find_one({"_id": foreign_result["_id"]}))

        # A late record from an older revision cannot be read, replayed, or submitted in the new revision.
        await self.db.form_attempts.insert_one(delayed_attempt)
        await self.db.form_responses.insert_one(delayed_result)
        self.assertEqual((await self.request("GET", f"{history_path}/{completed}")).status_code, 404)
        self.assertEqual((await self.submit_attempt(form_id, completed, [])).status_code, 404)
        self.assertEqual((await self.submit_attempt(form_id, active, [])).status_code, 409)
        newer = (await self.start_attempt(form_id))["attempt_id"]
        self.assertEqual((await self.submit_attempt(form_id, newer, [])).status_code, 201)
        in_progress = (await self.start_attempt(form_id))["attempt_id"]
        self.assertEqual((await self.reset_results(form_id, 1)).status_code, 204)
        self.assertIsNone(await self.db.form_attempts.find_one({"_id": ObjectId(active)}))
        self.assertIsNone(await self.db.form_responses.find_one({"_id": ObjectId(completed)}))
        history = await self.request("GET", history_path)
        self.assertEqual(history.json()["results_revision"], 2)
        self.assertEqual([item["id"] for item in history.json()["items"]], [newer])
        self.assertIsNotNone(await self.db.form_attempts.find_one({"_id": ObjectId(in_progress)}))

    async def test_abandonment_is_owner_scoped_retryable_and_keeps_completed_results(self):
        form_id = await self.add_item(questions=[STORED_QUESTION])
        foreign_form = await self.add_item(owner=OTHER, questions=[STORED_QUESTION])
        attempt = (await self.start_attempt(form_id))["attempt_id"]
        foreign = (await self.start_attempt(foreign_form, OTHER))["attempt_id"]
        saved = (await self.start_attempt(form_id))["attempt_id"]
        self.assertEqual((await self.submit_attempt(form_id, saved, [])).status_code, 201)
        for parent, oid, owner, status_code in (
            (form_id, attempt, OTHER, 404),
            (form_id, attempt, None, 401),
            (form_id, foreign, OWNER, 204),
            (form_id, attempt, OWNER, 204),
            (form_id, attempt, OWNER, 204),
            (form_id, saved, OWNER, 204),
        ):
            response = await self.request("DELETE", f"/forms/{parent}/attempts/{oid}", owner=owner)
            self.assertEqual(response.status_code, status_code, response.text)
        self.assertIsNotNone(await self.db.form_attempts.find_one({"_id": ObjectId(foreign)}))
        self.assertIsNone(await self.db.form_attempts.find_one({"_id": ObjectId(attempt)}))
        self.assertEqual((await self.submit_attempt(form_id, attempt, [])).status_code, 404)
        self.assertIsNotNone(await self.db.form_responses.find_one({"_id": ObjectId(saved)}))

    async def test_uncertain_edit_update_recovers_on_a_new_attempt(self):
        form_id = await self.add_item(questions=[STORED_QUESTION])
        await self.add_response(form_id)
        await self.start_attempt(form_id)

        async def edit_then_disconnect(*args, **kwargs):
            await self.db.forms.find_one_and_update(*args, **kwargs)
            raise AutoReconnect("edit outcome unknown")

        collections = {
            "forms": SimpleNamespace(
                find_one_and_update=edit_then_disconnect, write_concern=self.db.forms.write_concern,
            ),
            "form_attempts": self.db.form_attempts,
            "form_responses": self.db.form_responses,
        }
        edited = [{**QUESTION, "title": "Changed"}]
        with patch.object(form_maintenance, "db", collections), patch.object(form_routes.logger, "exception"):
            failure = await self.replace_questions(form_id, 1, edited, confirm=True)
        self.assertEqual(failure.status_code, 503, failure.text)
        saved = await self.db.forms.find_one({"_id": form_id})
        self.assertEqual(saved["results_cleanup"], {"operation": "question_edit", "pending": True})
        self.assertEqual(saved["questions_version"], 2)
        self.assertEqual(await self.db.form_responses.count_documents({"form_id": form_id}), 1)
        hidden = await self.request("GET", f"/forms/{form_id}/responses")
        self.assertEqual(hidden.json()["items"], [])

        fresh = await self.start_attempt(form_id)
        self.assertEqual(fresh["questions_version"], 2)
        self.assertEqual(await self.db.form_responses.count_documents({"form_id": form_id}), 0)
        self.assertEqual(await self.db.form_attempts.distinct("_id", {"form_id": form_id}), [ObjectId(fresh["attempt_id"])])
        finished = await self.db.forms.find_one({"_id": form_id})
        self.assertEqual(finished["results_cleanup"], {"operation": "question_edit", "pending": False})
        self.assertEqual((await self.replace_questions(form_id, 1, edited, confirm=True)).status_code, 409)
        self.assertEqual((await self.reset_results(form_id, 0)).status_code, 409)

    async def test_reset_resumes_after_each_interrupted_cleanup_step(self):
        for collection_name, method in (
            ("form_attempts", "delete_many"), ("form_responses", "delete_many"), ("forms", "update_one"),
        ):
            with self.subTest(collection=collection_name):
                form_id = await self.add_item(questions=[STORED_QUESTION])
                previous = await self.add_response(form_id)
                await self.start_attempt(form_id)
                collections = {name: self.db[name] for name in ("forms", "form_attempts", "form_responses")}
                collection = collections[collection_name]
                operations = {
                    name: getattr(collection, name)
                    for name in ("write_concern", "delete_many", "find_one", "find_one_and_update", "update_one")
                }
                operations[method] = AsyncMock(side_effect=AutoReconnect)
                collections[collection_name] = SimpleNamespace(**operations)

                with patch.object(form_maintenance, "db", collections), patch.object(response_routes.logger, "exception"):
                    failure = await self.reset_results(form_id, 0)
                self.assertEqual(failure.status_code, 503, failure.text)
                saved = await self.db.forms.find_one({"_id": form_id})
                self.assertEqual(saved["results_revision"], 1)
                self.assertEqual(saved["results_cleanup"], {"operation": "result_reset", "pending": True})
                hidden = await self.request("GET", f"/forms/{form_id}/responses/{previous['_id']}")
                self.assertEqual(hidden.status_code, 404, hidden.text)

                renamed = await self.request("PATCH", f"/forms/{form_id}", json={"title": "New title"})
                self.assertEqual(renamed.status_code, 200, renamed.text)
                self.assertEqual(await self.db.form_attempts.count_documents({"form_id": form_id}), 0)
                self.assertEqual(await self.db.form_responses.count_documents({"form_id": form_id}), 0)
                recovered = await self.db.forms.find_one({"_id": form_id})
                self.assertEqual(recovered["results_cleanup"], {"operation": "result_reset", "pending": False})
                self.assertEqual(recovered["questions_version"], 1)
                self.assertEqual((await self.reset_results(form_id, 0)).status_code, 204)

    async def test_revision_changes_reject_inconsistent_response_ownership_before_writing(self):
        form_id = await self.add_item(questions=[STORED_QUESTION])
        await self.add_response(form_id, owner=OTHER)
        before = await self.db.forms.find_one({"_id": form_id})
        attempt = (await self.start_attempt(form_id))["attempt_id"]
        for result in (await self.reset_results(form_id, 0), await self.replace_questions(form_id, 1, [], confirm=True)):
            self.assertEqual(result.status_code, 409, result.text)
        self.assertEqual(await self.db.forms.find_one({"_id": form_id}), before)
        self.assertIsNotNone(await self.db.form_attempts.find_one({"_id": ObjectId(attempt)}))

    async def test_submission_scores_all_question_types_and_persists_only_selections_and_totals(self):
        single = {**STORED_QUESTION, "input_type": "single_choice"}
        multiple = {
            **STORED_QUESTION, "input_type": "multiple_choice", "correct_options": [1, 2],
            "options": [{"id": i, "answer": str(i)} for i in range(1, 5)],
        }
        questions = [
            {**question, "id": index} for index, question in enumerate(
                (single, single, STORED_QUESTION, STORED_QUESTION, multiple, multiple, multiple, single, multiple), 1,
            )
        ]
        form_id = await self.add_item(questions=questions, questions_version=4)
        attempt = await self.start_attempt(form_id)
        attempt_id = ObjectId(attempt["attempt_id"])
        choices = {1: [1], 2: [2], 3: [1], 4: [2], 5: [3, 1, 2], 6: [1, 3, 4], 7: [], 9: [1, 2]}
        answers = [{"question_id": qid, "option_ids": ids} for qid, ids in reversed(tuple(choices.items()))]
        submitted = await self.submit_attempt(form_id, attempt_id, answers)
        self.assertEqual(submitted.status_code, 201, submitted.text)
        self.assertEqual(submitted.headers["cache-control"], "no-store")
        result = submitted.json()
        self.assertEqual((result["id"], result["form_id"], result["questions_version"]),
                         (str(attempt_id), str(form_id), 4))
        self.assertEqual((result["earned_points"], result["max_points"], result["score"]), (5, 13, 38.46))
        self.assertEqual([row["id"] for row in result["questions"]], list(range(1, 10)))
        self.assertEqual([row["earned_points"] for row in result["questions"]], [1, 0, 1, 0, 1, 0, 0, 0, 2])
        self.assertEqual([row["max_points"] for row in result["questions"]], [1, 1, 1, 1, 2, 2, 2, 1, 2])
        self.assertEqual(result["questions"][4]["correct_options"], [1, 2])
        self.assertEqual(result["questions"][4]["selected_option_ids"], [3, 1, 2])
        self.assertEqual(result["questions"][4]["options"][0], {"id": 1, "answer": "1", "description": None})

        stored = await self.db.form_responses.find_one({"_id": attempt_id})
        self.assertEqual(set(stored), {
            "_id", "user_id", "form_id", "questions_version", "answers", "earned_points",
            "max_points", "score", "finish_time", "created_at", "results_revision",
        })
        self.assertEqual(stored["results_revision"], 0)
        self.assertEqual((stored["user_id"], stored["form_id"], stored["answers"]), (OWNER, form_id, answers))
        self.assertIsNone(await self.db.form_attempts.find_one({"_id": attempt_id}))

        equivalent = [
            {"question_id": qid, "option_ids": list(reversed(ids))} for qid, ids in choices.items() if ids
        ] + [{"question_id": 8, "option_ids": []}]
        replay = await self.submit_attempt(form_id, attempt_id, equivalent)
        self.assertEqual((replay.status_code, replay.json()), (200, result))
        rejected = await self.submit_attempt(form_id, attempt_id, [])
        self.assertEqual(rejected.status_code, 409, rejected.text)
        detail = await self.request("GET", f"/forms/{form_id}/responses/{attempt_id}")
        self.assertEqual((detail.status_code, detail.json()), (200, result))
        self.assertEqual(await self.db.form_responses.count_documents({"_id": attempt_id}), 1)

    async def test_submission_rejects_malformed_or_invalid_answers_before_writing(self):
        form_id = await self.add_item(questions=[STORED_QUESTION])
        attempt_id = ObjectId((await self.start_attempt(form_id))["attempt_id"])
        selection = {"question_id": 1, "option_ids": [1]}
        for body in (
            {}, {"answers": [], "finish_time": 0}, {"answers": [], "score": 100}, {"answers": [], "questions_version": 1},
            {"answers": [selection, selection]}, {"answers": [{**selection, "question_id": True}]},
            {"answers": [{**selection, "question_id": 2}]}, {"answers": [{**selection, "question_id": 2, "option_ids": []}]},
            {"answers": [{**selection, "option_ids": [3]}]}, {"answers": [{**selection, "option_ids": [1, 1]}]},
            {"answers": [{**selection, "option_ids": [1, 2]}]}, {"answers": [{**selection, "option_ids": ["1"]}]},
        ):
            with self.subTest(body=body):
                result = await self.request("POST", f"/forms/{form_id}/attempts/{attempt_id}/submit", json=body)
                self.assertEqual(result.status_code, 422, result.text)
        self.assertEqual(await self.db.form_responses.count_documents({}), 0)
        self.assertIsNotNone(await self.db.form_attempts.find_one({"_id": attempt_id}))

        unanswered = await self.submit_attempt(form_id, attempt_id, [])
        self.assertEqual(unanswered.status_code, 201, unanswered.text)
        result = unanswered.json()
        self.assertEqual((result["earned_points"], result["max_points"], result["score"]), (0, 1, 0))
        self.assertEqual(result["answers"], [])
        self.assertEqual(result["questions"][0]["selected_option_ids"], [])

    async def test_submission_and_results_enforce_ownership_and_form_scope(self):
        form_id = await self.add_item(questions=[STORED_QUESTION])
        other_form = await self.add_item()
        attempt_id = (await self.start_attempt(form_id))["attempt_id"]
        for request_form, request_attempt, owner, status_code in (
            (form_id, attempt_id, None, 401),
            (form_id, attempt_id, OTHER, 404),
            (other_form, attempt_id, OWNER, 404),
            (form_id, ObjectId(), OWNER, 404),
            (form_id, "invalid", OWNER, 422),
        ):
            result = await self.submit_attempt(request_form, request_attempt, [], owner=owner)
            self.assertEqual(result.status_code, status_code, result.text)
        self.assertEqual(await self.db.form_responses.count_documents({}), 0)

        submitted = await self.submit_attempt(form_id, attempt_id, [])
        self.assertEqual(submitted.status_code, 201, submitted.text)
        for path, owner, status_code in (
            (f"/forms/{form_id}/responses", OTHER, 404),
            (f"/forms/{form_id}/responses/{attempt_id}", OTHER, 404),
            (f"/forms/{other_form}/responses/{attempt_id}", OWNER, 404),
            (f"/forms/{form_id}/responses/{attempt_id}", None, 401),
            (f"/forms/{form_id}/responses/invalid", OWNER, 422),
        ):
            response = await self.request("GET", path, owner=owner)
            self.assertEqual(response.status_code, status_code, response.text)
        replay = await self.submit_attempt(form_id, attempt_id, [], owner=OTHER)
        self.assertEqual(replay.status_code, 404, replay.text)

    async def test_stale_attempts_conflict_and_completed_results_keep_saved_totals(self):
        form_id = await self.add_item(questions=[STORED_QUESTION])
        completed_id = (await self.start_attempt(form_id))["attempt_id"]
        active_id = ObjectId((await self.start_attempt(form_id))["attempt_id"])
        choices = [{"question_id": 1, "option_ids": [1]}]
        complete = await self.submit_attempt(form_id, completed_id, choices)
        self.assertEqual(complete.status_code, 201, complete.text)
        original = complete.json()
        legacy = await self.add_response(form_id)
        await self.db.forms.update_one(
            {"_id": form_id}, {"$inc": {"questions_version": 1}, "$set": {"questions.0.correct_options": [2]}},
        )

        stale = await self.submit_attempt(form_id, active_id, choices)
        self.assertEqual(stale.status_code, 409, stale.text)
        self.assertIsNotNone(await self.db.form_attempts.find_one({"_id": active_id}))
        mismatched = await self.request("GET", f"/forms/{form_id}/responses/{completed_id}")
        self.assertEqual((mismatched.status_code, mismatched.json()), (200, {**original, "questions": None}))
        replay = await self.submit_attempt(form_id, completed_id, choices)
        self.assertEqual((replay.status_code, replay.json()), (200, mismatched.json()))
        prior = await self.request("GET", f"/forms/{form_id}/responses/{legacy['_id']}")
        self.assertEqual(prior.status_code, 200, prior.text)
        self.assertEqual(prior.json()["score"], 0)
        for field in ("questions_version", "questions", "earned_points", "max_points", "finish_time"):
            self.assertIsNone(prior.json()[field])

    async def test_submission_timing_respects_deadline_and_exact_expiry(self):
        form_id = await self.add_item(questions=[STORED_QUESTION], time_to_finish=45)
        # Freeze ahead of real time so MongoDB's TTL monitor cannot race the boundary checks.
        started = datetime.now(timezone.utc).replace(microsecond=0) + timedelta(minutes=5)
        deadline = started + timedelta(seconds=45)
        expiry = deadline + timedelta(seconds=10)
        cases = (
            (deadline - timedelta(milliseconds=1), 201, 44),
            (deadline, 201, 45),
            (expiry - timedelta(milliseconds=1), 201, 45),
            (expiry, 410, None),
        )
        with patch.object(form_attempts, "datetime", wraps=datetime) as start_clock:
            start_clock.now.return_value = started
            attempt_ids = [(await self.start_attempt(form_id))["attempt_id"] for _ in cases]
        changed = await self.request("PATCH", f"/forms/{form_id}", json={"time_to_finish": None})
        self.assertEqual(changed.status_code, 200, changed.text)
        with (
            patch.object(form_attempts, "datetime", wraps=datetime) as start_clock,
            patch.object(form_responses, "datetime", wraps=datetime) as submit_clock,
        ):
            start_clock.now.return_value = started
            untimed = await self.start_attempt(form_id)
            for attempt_id, (time, expected_status, finish_time) in zip(attempt_ids, cases, strict=True):
                submit_clock.now.return_value = time
                submitted = await self.submit_attempt(form_id, attempt_id, [])
                self.assertEqual(submitted.status_code, expected_status, submitted.text)
                stored = await self.db.form_responses.find_one({"_id": ObjectId(attempt_id)})
                if expected_status == 201:
                    self.assertEqual(submitted.json()["finish_time"], finish_time)
                    self.assertEqual(stored["finish_time"], finish_time)
                else:
                    self.assertIsNone(stored)
                    self.assertIsNotNone(await self.db.form_attempts.find_one({"_id": ObjectId(attempt_id)}))
                    await self.db.form_attempts.delete_one({"_id": ObjectId(attempt_id)})
                    removed = await self.submit_attempt(form_id, attempt_id, [])
                    self.assertEqual(removed.status_code, 404, removed.text)
            submit_clock.now.return_value = started + timedelta(seconds=65, milliseconds=999)
            submitted = await self.submit_attempt(form_id, untimed["attempt_id"], [])
            self.assertEqual(submitted.status_code, 201, submitted.text)
            self.assertEqual(submitted.json()["finish_time"], 65)
            submit_clock.now.return_value = expiry + timedelta(hours=25)
            replay = await self.submit_attempt(form_id, untimed["attempt_id"], [])
            self.assertEqual((replay.status_code, replay.json()), (200, submitted.json()))

    async def test_concurrent_inserts_return_the_same_saved_response(self):
        form_id = await self.add_item(questions=[STORED_QUESTION])
        attempt_id = (await self.start_attempt(form_id))["attempt_id"]
        barrier = asyncio.Barrier(2)

        async def insert_together(document):
            await asyncio.wait_for(barrier.wait(), timeout=3)
            return await self.db.form_responses.insert_one(document)

        responses = SimpleNamespace(
            find_one=self.db.form_responses.find_one,
            insert_one=insert_together,
            write_concern=self.db.form_responses.write_concern,
        )
        data = FormAttemptSubmit(answers=[{"question_id": 1, "option_ids": [1]}])
        # Call the core path directly so both writes reach MongoDB without the single-process writer lock.
        with patch.object(form_responses, "db", {"form_responses": responses, "form_attempts": self.db.form_attempts}):
            first, second = await asyncio.gather(*(
                form_responses.submit_form_attempt(str(OWNER), str(form_id), attempt_id, data) for _ in range(2)
            ))
        self.assertCountEqual([first[1], second[1]], [True, False])
        self.assertEqual(first[0], second[0])
        self.assertEqual(await self.db.form_responses.count_documents({"_id": ObjectId(attempt_id)}), 1)
        self.assertEqual(await self.db.form_attempts.count_documents({"_id": ObjectId(attempt_id)}), 0)

    async def test_uncertain_insert_can_be_replayed_and_does_not_discard_the_temporary_attempt(self):
        form_id = await self.add_item(questions=[STORED_QUESTION])
        for committed in (False, True):
            with self.subTest(committed=committed):
                attempt_id = ObjectId((await self.start_attempt(form_id))["attempt_id"])

                async def uncertain_insert(document):
                    if committed:
                        await self.db.form_responses.insert_one(document)
                    raise AutoReconnect("attempt outcome unknown")

                find = AsyncMock(side_effect=[None, AutoReconnect("read temporarily unavailable")]) if committed else (
                    self.db.form_responses.find_one
                )
                responses = SimpleNamespace(
                    find_one=find, insert_one=uncertain_insert, write_concern=self.db.form_responses.write_concern,
                )
                with (
                    patch.object(form_responses, "db", {"form_responses": responses, "form_attempts": self.db.form_attempts}),
                    patch.object(response_routes.logger, "exception"),
                ):
                    failed = await self.submit_attempt(form_id, attempt_id, [])
                self.assertEqual(failed.status_code, 503, failed.text)
                self.assertIsNotNone(await self.db.form_attempts.find_one({"_id": attempt_id}))
                self.assertEqual(await self.db.form_responses.count_documents({"_id": attempt_id}), int(committed))

                retry = await self.submit_attempt(form_id, attempt_id, [])
                self.assertEqual(retry.status_code, 200 if committed else 201, retry.text)
                self.assertEqual(await self.db.form_responses.count_documents({"_id": attempt_id}), 1)
                self.assertIsNone(await self.db.form_attempts.find_one({"_id": attempt_id}))

    async def test_cleanup_failure_still_returns_saved_result_and_replay_removes_attempt(self):
        form_id = await self.add_item(questions=[STORED_QUESTION])
        attempt_id = ObjectId((await self.start_attempt(form_id))["attempt_id"])
        attempts = SimpleNamespace(
            find_one=self.db.form_attempts.find_one, delete_one=AsyncMock(side_effect=AutoReconnect),
        )
        with (
            patch.object(form_responses, "db", {"form_responses": self.db.form_responses, "form_attempts": attempts}),
            patch.object(form_responses.logger, "warning"),
        ):
            first = await self.submit_attempt(form_id, attempt_id, [])
        self.assertEqual(first.status_code, 201, first.text)
        self.assertIsNotNone(await self.db.form_attempts.find_one({"_id": attempt_id}))
        retry = await self.submit_attempt(form_id, attempt_id, [])
        self.assertEqual((retry.status_code, retry.json()), (200, first.json()))
        self.assertIsNone(await self.db.form_attempts.find_one({"_id": attempt_id}))

    async def test_response_history_paginates_tied_dates_and_limits_the_cursor_to_a_form(self):
        form_id = await self.add_item(questions=[STORED_QUESTION])
        other_form = await self.add_item()
        path = f"/forms/{form_id}/responses"
        empty = await self.request("GET", path)
        self.assertEqual(empty.json(), {"items": [], "next_cursor": None, "has_more": False, "results_revision": 0})
        await self.start_attempt(form_id)
        history = [await self.add_response(form_id) for _ in range(3)]
        inconsistent = await self.add_response(form_id, owner=OTHER)
        await self.add_response(other_form)
        first_page = await self.request("GET", path, params={"limit": 1})
        old_cursor = first_page.json()["next_cursor"]
        self.assertIsNotNone(old_cursor)
        cursor = None
        for row in reversed(history):
            params = {"limit": 1, "cursor": cursor} if cursor is not None else {"limit": 1}
            page = await self.request("GET", path, params=params)
            self.assertEqual(page.status_code, 200, page.text)
            item, = page.json()["items"]
            self.assertEqual(item["id"], str(row["_id"]))
            self.assertEqual(set(item), {
                "id", "form_id", "questions_version", "earned_points", "max_points", "score", "finish_time", "created_at",
            })
            cursor = page.json()["next_cursor"]
            self.assertEqual(page.json()["has_more"], cursor is not None)
            if cursor is not None:
                unrelated = await self.request("GET", f"/forms/{other_form}/responses", params={"cursor": cursor})
                self.assertEqual(unrelated.status_code, 422, unrelated.text)
        self.assertIsNone(cursor)
        self.assertEqual((await self.request("GET", path, params={"limit": 101})).status_code, 422)
        await self.db.form_responses.delete_one({"_id": inconsistent["_id"]})
        self.assertEqual((await self.reset_results(form_id, 0)).status_code, 204)
        latest = await self.request("GET", path, params={"limit": 1})
        self.assertEqual(latest.json(), {"items": [], "next_cursor": None, "has_more": False, "results_revision": 1})
        old_page = await self.request("GET", path, params={"cursor": old_cursor})
        self.assertEqual(old_page.status_code, 422, old_page.text)

    async def test_attempt_start_requires_authentication_ownership_and_questions(self):
        empty_id = await self.add_item()
        foreign_id = await self.add_item(owner=OTHER, questions=[STORED_QUESTION])
        for form_id, owner, status_code in (
            (empty_id, None, 401),
            (empty_id, OWNER, 409),
            (foreign_id, OWNER, 404),
            (ObjectId(), OWNER, 404),
            ("invalid", OWNER, 422),
        ):
            with self.subTest(form_id=form_id, owner=owner):
                response = await self.request("POST", f"/forms/{form_id}/attempts", owner=owner)
                self.assertEqual(response.status_code, status_code, response.text)
        self.assertEqual(await self.db.form_attempts.count_documents({}), 0)
        self.assertEqual(await self.db.form_responses.count_documents({}), 0)

    async def test_attempt_shuffles_questions_and_options_without_exposing_answers(self):
        second_question = {
            **STORED_QUESTION, "id": 6, "title": "Select two", "input_type": "multiple_choice",
            "options": [
                {"id": 9, "answer": "First", "description": "Hint"},
                {"id": 2, "answer": "Second"},
                {"id": 7, "answer": "Third"},
            ],
            "correct_options": [9, 7],
        }
        questions = [STORED_QUESTION, second_question]
        form_id = await self.add_item(questions=questions, title="Quiz", description="Review", questions_version=3)
        # A controlled shuffle tests both nesting levels without relying on random orders being different.
        with patch.object(form_attempts, "shuffle", side_effect=list.reverse):
            payload = await self.start_attempt(form_id)
        self.assertEqual(set(payload), {
            "attempt_id", "form_id", "title", "description", "questions_version",
            "started_at", "deadline", "expires_at", "questions",
        })
        self.assertEqual((payload["form_id"], payload["title"], payload["description"], payload["questions_version"]),
                         (str(form_id), "Quiz", "Review", 3))
        self.assertEqual([q["id"] for q in payload["questions"]], [6, 1])
        for public, stored in zip(payload["questions"], reversed(questions), strict=True):
            self.assertEqual(set(public), {"id", "title", "input_type", "options"})
            self.assertEqual((public["title"], public["input_type"]), (stored["title"], stored["input_type"]))
            self.assertEqual(public["options"], [
                {"id": option["id"], "answer": option["answer"], "description": option.get("description")}
                for option in reversed(stored["options"])
            ])
        self.assertEqual((await self.db.forms.find_one({"_id": form_id}))["questions"], questions)
        author_view = await self.request("GET", f"/forms/{form_id}")
        self.assertEqual(author_view.status_code, 200, author_view.text)
        self.assertEqual([q["correct_options"] for q in author_view.json()["questions"]], [[1], [9, 7]])

    async def test_attempt_timing_and_version_are_snapshotted_at_start(self):
        form_id = await self.add_item(questions=[STORED_QUESTION], time_to_finish=45, questions_version=7)
        # Freeze near the database's current time so the TTL monitor cannot race the assertions.
        now = datetime.now(timezone.utc).replace(microsecond=123456)
        with patch.object(form_attempts, "datetime", wraps=datetime) as clock:
            clock.now.return_value = now
            timed = await self.start_attempt(form_id)
            changed = await self.request("PATCH", f"/forms/{form_id}", json={"time_to_finish": None})
            self.assertEqual(changed.status_code, 200, changed.text)
            untimed = await self.start_attempt(form_id)

        started = now.replace(microsecond=123000)
        deadline = started + timedelta(seconds=45)
        self.assertNotEqual(timed["attempt_id"], untimed["attempt_id"])
        self.assertEqual(await self.db.form_attempts.count_documents({"form_id": form_id}), 2)
        for public, expected_deadline, expires in (
            (timed, deadline, deadline + timedelta(seconds=10)),
            (untimed, None, started + timedelta(hours=24)),
        ):
            self.assertEqual(datetime.fromisoformat(public["started_at"]), started)
            if expected_deadline is None:
                self.assertIsNone(public["deadline"])
            else:
                self.assertEqual(datetime.fromisoformat(public["deadline"]), expected_deadline)
            self.assertEqual(datetime.fromisoformat(public["expires_at"]), expires)
            attempt_id = ObjectId(public["attempt_id"])
            self.assertEqual(await self.db.form_attempts.find_one({"_id": attempt_id}), {
                "_id": attempt_id, "user_id": OWNER, "form_id": form_id, "questions_version": 7,
                "started_at": started, "deadline": expected_deadline, "expires_at": expires, "results_revision": 0,
            })
        self.assertEqual(await self.db.form_responses.count_documents({}), 0)

    async def test_attempt_start_reports_an_unconfirmed_write(self):
        form_id = await self.add_item(questions=[STORED_QUESTION])
        broken_collection = SimpleNamespace(
            write_concern=self.db.form_attempts.write_concern,
            insert_one=AsyncMock(side_effect=AutoReconnect("outcome unknown")),
        )
        with (
            patch.object(form_attempts, "db", {"form_attempts": broken_collection}),
            patch.object(form_routes.logger, "exception"),
        ):
            response = await self.request("POST", f"/forms/{form_id}/attempts")
        self.assertEqual(response.status_code, 503, response.text)
        self.assertEqual(response.json(), {"code": "form_attempt_start_unconfirmed", "detail": "Could not confirm the attempt start. Try again."})
        broken_collection.insert_one.assert_awaited_once()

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

    async def test_form_metadata_write_reports_unconfirmed_outcome_and_can_be_refetched(self):
        form_id = await self.add_item(questions=[STORED_QUESTION])

        async def change_then_disconnect(*args, **kwargs):
            await self.db.forms.find_one_and_update(*args, **kwargs)
            raise AutoReconnect("metadata outcome unknown")

        unreliable = SimpleNamespace(find_one_and_update=change_then_disconnect)
        with patch.object(form_routes, "forms_collection", unreliable), patch.object(form_routes.logger, "exception"):
            result = await self.request("PATCH", f"/forms/{form_id}", json={"title": "Renamed"})
        self.assertEqual(result.status_code, 503, result.text)
        detail = await self.request("GET", f"/forms/{form_id}")
        self.assertEqual(detail.status_code, 200, detail.text)
        self.assertEqual(detail.json()["title"], "Renamed")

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
        form_id = await self.add_item(questions=[STORED_QUESTION])
        other_form = await self.add_item(questions=[STORED_QUESTION])
        note_id = await self.add_item(kind="note")
        foreign_form = await self.add_item(owner=OTHER, questions=[STORED_QUESTION])
        for start_id, owner in ((form_id, OWNER), (other_form, OWNER), (foreign_form, OTHER)):
            await self.start_attempt(start_id, owner)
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
        self.assertEqual(await self.db.form_attempts.count_documents({"form_id": form_id}), 1)
        await self.db.form_responses.delete_one({"_id": inconsistent["_id"]})

        deleted = await self.request("POST", "/bulk/delete", json=selection)
        self.assertEqual(deleted.json(), {"deleted": 2, "skipped": 2})
        self.assertIsNone(await self.db.forms.find_one({"_id": form_id}))
        self.assertIsNone(await self.db.notes.find_one({"_id": note_id}))
        self.assertIsNone(await self.db.links.find_one({"_id": link_id}))
        self.assertEqual(await self.db.form_responses.find({"user_id": OTHER}).to_list(), [foreign])
        self.assertEqual(await self.db.form_responses.find({"user_id": OWNER}).to_list(), [unrelated])
        self.assertCountEqual(await self.db.form_attempts.distinct("form_id"), [other_form, foreign_form])

        removed = await self.request("DELETE", f"/forms/{other_form}")
        self.assertEqual((removed.status_code, removed.json()), (200, {"deleted": 1}))
        self.assertEqual(await self.db.form_attempts.distinct("form_id"), [foreign_form])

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
            patch.object(items, "db", {
                "forms": self.db.forms, "notes": self.db.notes,
                "form_responses": broken_responses, "containers": self.db.containers,
            }),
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
        await self.db.forms.update_one({"_id": form_id}, {"$set": {"questions": [STORED_QUESTION]}})
        await self.start_attempt(form_id)
        foreign_form = await self.add_item(owner=OTHER, questions=[STORED_QUESTION])
        await self.start_attempt(foreign_form, OTHER)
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
        self.assertEqual(await self.db.form_attempts.count_documents({"form_id": form_id}), 1)

        await self.db.form_responses.delete_one({"_id": inconsistent["_id"]})
        with patch.object(accounts, "ensure_form_response_owners", wraps=accounts.ensure_form_response_owners) as preflight:
            retry = await self.request("DELETE", "/auth/me", json={"password": password})
            self.assertEqual(retry.status_code, 204, retry.text)
        self.assertEqual([len(call.args[2]) for call in preflight.await_args_list], [100, 1])
        for collection in ("forms", "form_responses", "form_attempts", "links", "notes", "tags"):
            self.assertEqual(await self.db[collection].count_documents({"user_id": OWNER}), 0)
        self.assertIsNone(await self.db.users.find_one({"_id": OWNER}))
        self.assertEqual((await self.request("GET", "/forms/")).status_code, 401)
        self.assertEqual((await self.request("GET", f"/forms/{foreign_form}", owner=OTHER)).status_code, 200)
        self.assertIsNotNone(await self.db.links.find_one({"_id": foreign_link}))
        self.assertIsNotNone(await self.db.form_responses.find_one({"_id": foreign_response["_id"]}))
        self.assertEqual(await self.db.form_attempts.count_documents({"form_id": foreign_form}), 1)
