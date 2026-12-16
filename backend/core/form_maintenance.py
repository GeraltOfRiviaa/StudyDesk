from datetime import datetime, timezone
from typing import Literal

from pymongo import ReturnDocument
from pymongo.errors import InvalidOperation

from core.collections import FORM_ATTEMPTS_COLLECTION, ITEM_COLLECTIONS
from core.files import finish_on_cancel
from core.items import ensure_form_response_owners, get_item
from database import db
from models.form import FormDB, FormQuestionsReplace, Question
from models.types import MAX_BSON_INT32, MAX_BSON_INT64, PyObjectId, TypesEnum
from core.api_errors import ApiError


CLEANUP_PROJECTION = {"user_id": 1, "results_revision": 1, "results_cleanup": 1}
CleanupOperation = Literal["question_edit", "result_reset"]


def current_results_filter(revision: int) -> dict:
    # MongoDB's null match includes a missing field, so pre-CP5 documents belong to revision zero.
    return {"results_revision": revision if revision else {"$in": [0, None]}}


async def _finish_cleanup(form: dict) -> None:
    revision = form["results_revision"]
    dependencies = {
        "user_id": form["user_id"],
        "form_id": form["_id"],
        "$or": [{"results_revision": {"$lt": revision}}, {"results_revision": None}],
    }
    # Only delete older revisions. Repeating an interrupted delete cannot touch a later result or attempt.
    attempts = await db[FORM_ATTEMPTS_COLLECTION].delete_many(dependencies)
    if not attempts.acknowledged:
        raise InvalidOperation("Could not confirm old attempt cleanup.")
    responses = await db["form_responses"].delete_many(dependencies)
    if not responses.acknowledged:
        raise InvalidOperation("Could not confirm old response cleanup.")

    forms = db[ITEM_COLLECTIONS[TypesEnum.form]]
    completed = await forms.update_one(
        {"_id": form["_id"], "user_id": form["user_id"], "results_revision": revision},
        {"$set": {"results_cleanup.pending": False}},
    )
    if not completed.acknowledged or completed.matched_count != 1:
        raise InvalidOperation("Could not confirm form cleanup completion.")
    # Keep the operation type even after cleanup, so a reset retry can distinguish edits from resets.
    form["results_cleanup"]["pending"] = False


async def resume_form_cleanup(form: dict) -> None:
    if form.get("results_cleanup", {}).get("pending"):
        await finish_on_cancel(_finish_cleanup(form))


async def _advance_revision(form: dict, operation: CleanupOperation, changes: dict) -> dict:
    forms = db[ITEM_COLLECTIONS[TypesEnum.form]]
    attempts = db[FORM_ATTEMPTS_COLLECTION]
    responses = db["form_responses"]
    if not all(collection.write_concern.acknowledged for collection in (forms, attempts, responses)):
        raise InvalidOperation("Form cleanup requires acknowledged writes.")

    revision = form.get("results_revision", 0)
    if revision == MAX_BSON_INT64:
        raise ApiError(status_code=409, detail="This form has reached the maximum results revision.", code="form_results_revision_limit")
    await ensure_form_response_owners(responses, form["user_id"], [form["_id"]])
    questions_version = form.get("questions_version", 1)
    # Publish the new revision and its cleanup marker together before removing any dependent records.
    updated = await forms.find_one_and_update(
        {
            "_id": form["_id"],
            "user_id": form["user_id"],
            "questions_version": questions_version if questions_version > 1 else {"$in": [1, None]},
            "results_cleanup.pending": {"$ne": True},
            **current_results_filter(revision),
        },
        {"$set": {
            **changes,
            "results_revision": revision + 1,
            "results_cleanup": {"operation": operation, "pending": True},
        }},
        return_document=ReturnDocument.AFTER,
    )
    if updated is None:
        current = await get_item(str(form["user_id"]), TypesEnum.form, str(form["_id"]), not_found_detail="Form not found")
        raise ApiError(status_code=409, detail={
            "message": "The form changed. Refresh and retry.",
            "questions_version": current.get("questions_version", 1),
            "results_revision": current.get("results_revision", 0),
        }, code="form_changed")
    await _finish_cleanup(updated)
    return updated


def _question_content(question: Question) -> dict:
    return {
        **question.model_dump(exclude={"created_at", "updated_at"}),
        # Correct option IDs are a set for scoring. The question and option lists still compare in order.
        "correct_options": sorted(question.correct_options),
    }


async def replace_form_questions(user_id: PyObjectId, form_id: PyObjectId, data: FormQuestionsReplace) -> dict:
    form = await get_item(user_id, TypesEnum.form, form_id, not_found_detail="Form not found")
    await resume_form_cleanup(form)
    current = FormDB.model_validate(form)
    if data.expected_questions_version != current.questions_version:
        raise ApiError(status_code=409, detail={
            "message": "The form's questions changed. Refresh and retry.",
            "questions_version": current.questions_version,
        }, code="form_questions_changed")

    old_content = [_question_content(question) for question in current.questions]
    new_content = [_question_content(question) for question in data.questions]
    if old_content == new_content:
        return form
    if current.questions_version == MAX_BSON_INT32:
        raise ApiError(status_code=409, detail="This form has reached the maximum question version.", code="form_questions_version_limit")

    if not data.confirm:
        count = await db["form_responses"].count_documents({
            "user_id": form["user_id"], "form_id": form["_id"],
            **current_results_filter(form.get("results_revision", 0)),
        })
        if count:
            raise ApiError(status_code=409, detail={
                "message": "Replacing these questions permanently deletes the form's results.",
                "confirmation_required": True,
                "result_count": count,
            }, code="form_replace_confirm")

    now = datetime.now(timezone.utc)
    existing = {question.id: (question, content)
                for question, content in zip(current.questions, old_content, strict=True)}
    questions = []
    for question, content in zip(data.questions, new_content, strict=True):
        stored, stored_content = existing.get(question.id, (None, None))
        if stored is not None and stored_content == content:
            questions.append(stored.model_dump())
        else:
            questions.append({
                **question.model_dump(),
                "created_at": stored.created_at if stored else now,
                "updated_at": now,
            })

    return await finish_on_cancel(_advance_revision(form, "question_edit", {
        "questions": questions, "questions_version": current.questions_version + 1, "updated_at": now,
    }))


async def reset_form_results(user_id: PyObjectId, form_id: PyObjectId, expected_revision: int) -> None:
    form = await get_item(
        user_id, TypesEnum.form, form_id, not_found_detail="Form not found",
        projection={**CLEANUP_PROJECTION, "questions_version": 1},
    )
    current = form.get("results_revision", 0)
    if current == expected_revision + 1 and form.get("results_cleanup", {}).get("operation") == "result_reset":
        # A retry can clear an older write whose outcome was unknown at reset time.
        await finish_on_cancel(_finish_cleanup(form))
        return
    await resume_form_cleanup(form)
    if current != expected_revision:
        raise ApiError(status_code=409, detail={
            "message": "The form's results revision changed. Refresh before starting another reset.",
            "results_revision": current,
        }, code="form_results_changed")
    await finish_on_cancel(_advance_revision(form, "result_reset", {}))
