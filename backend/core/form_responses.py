import logging
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP

from bson import ObjectId
from pymongo.errors import InvalidOperation, PyMongoError

from core.collections import FORM_ATTEMPTS_COLLECTION
from core.files import finish_on_cancel
from core.form_maintenance import current_results_filter, resume_form_cleanup
from core.items import get_item
from core.pagination import CursorBoundary, cursor_fingerprint, decode_cursor, encode_cursor
from database import db
from models.form import FormDB
from models.form_attempt import AttemptOption
from models.form_response import (
    Answer,
    FormAttemptSubmit,
    FormResponseBase,
    FormResponseCreate,
    FormResult,
    FormResultQuestion,
    FormResultSummary,
    PaginatedFormResults,
    validate_response_against_form,
)
from models.types import PyObjectId, TypesEnum
from core.api_errors import ApiError


logger = logging.getLogger(__name__)
SUMMARY_PROJECTION = {
    "form_id": 1, "questions_version": 1, "earned_points": 1, "max_points": 1,
    "score": 1, "finish_time": 1, "created_at": 1,
}


def score_questions(form: FormDB, answers: list[Answer]) -> list[FormResultQuestion]:
    selections = {answer.question_id: answer.option_ids for answer in answers}
    scored = []
    for question in form.questions:
        selected_ids = selections.get(question.id, [])
        selected, correct = set(selected_ids), set(question.correct_options)
        # CP1 limits single choice and true/false to one selection, so the same rule scores all types.
        points = max(0, len(selected & correct) - len(selected - correct))
        scored.append(FormResultQuestion(
            id=question.id,
            title=question.title,
            input_type=question.input_type,
            options=[
                AttemptOption(id=option.id, answer=option.answer, description=option.description)
                for option in question.options
            ],
            correct_options=question.correct_options,
            selected_option_ids=selected_ids,
            earned_points=points,
            max_points=len(correct),
        ))
    return scored


def _result_details(document: dict, form: dict) -> FormResult:
    result = FormResult.model_validate(document)
    if result.questions_version == form.get("questions_version", 1):
        # Only the matching revision can explain the original score. Totals always come from storage.
        result.questions = score_questions(FormDB.model_validate(form), result.answers)
    return result


def _response_scope(user_id: PyObjectId, form_id: PyObjectId) -> dict[str, ObjectId]:
    return {"user_id": ObjectId(user_id), "form_id": ObjectId(form_id)}


async def list_form_results(
    user_id: PyObjectId, form_id: PyObjectId, *, limit: int, cursor: str | None,
) -> PaginatedFormResults:
    form = await get_item(
        user_id, TypesEnum.form, form_id, projection={"results_revision": 1}, not_found_detail="Form not found",
    )
    revision = form.get("results_revision", 0)
    query = {**_response_scope(user_id, form_id), **current_results_filter(revision)}
    context: dict[str, str | int] = {"mode": "form-responses", "owner": str(query["user_id"]), "form": str(query["form_id"])}
    # Keep existing history cursors valid until the first results invalidation.
    if revision:
        context["results_revision"] = revision
    fingerprint = cursor_fingerprint(**context)
    if cursor is not None:
        boundary = decode_cursor(cursor, fingerprint, text_limit=None)
        # Follow the same date and ID ordering used by the sort, including ties on the date.
        query["$or"] = [
            {"created_at": {"$lt": boundary.value}},
            {"created_at": boundary.value, "_id": {"$lt": boundary.item_id}},
        ]
    docs = await (
        db["form_responses"].find(query, SUMMARY_PROJECTION)
        .sort([("created_at", -1), ("_id", -1)]).limit(limit + 1).to_list(length=limit + 1)
    )
    next_cursor = None
    has_more = len(docs) > limit
    docs = docs[:limit]
    if has_more:
        last = docs[-1]
        next_cursor = encode_cursor(CursorBoundary(last["created_at"], last["_id"]), fingerprint)
    return PaginatedFormResults(
        items=[FormResultSummary.model_validate(doc) for doc in docs],
        has_more=has_more,
        next_cursor=next_cursor,
        results_revision=revision,
    )


async def get_form_result(user_id: PyObjectId, form_id: PyObjectId, response_id: PyObjectId) -> FormResult:
    form = await get_item(user_id, TypesEnum.form, form_id, not_found_detail="Form not found")
    document = await db["form_responses"].find_one({
        **_response_scope(user_id, form_id),
        **current_results_filter(form.get("results_revision", 0)),
        "_id": ObjectId(response_id),
    })
    if document is None:
        raise ApiError(status_code=404, detail="Result not found", code="result_not_found")
    return _result_details(document, form)


def _answered_selections(answers: list[Answer]) -> dict[int, set[int]]:
    # An empty selection and an omitted question are both unanswered.
    return {answer.question_id: set(answer.option_ids) for answer in answers if answer.option_ids}


async def _discard_attempt(scope: dict[str, ObjectId]) -> None:
    try:
        await db[FORM_ATTEMPTS_COLLECTION].delete_one(scope)
    except PyMongoError:
        # The response is already saved. A matching retry or TTL can finish cleanup.
        logger.warning("Could not remove submitted form attempt %s", scope["_id"], exc_info=True)


async def _replay_result(scope: dict[str, ObjectId], document: dict, data: FormAttemptSubmit, form: dict) -> FormResult:
    saved = FormResponseBase.model_validate(document)
    if _answered_selections(saved.answers) != _answered_selections(data.answers):
        raise ApiError(status_code=409, detail="This attempt was already submitted with different answers.", code="attempt_already_submitted")
    result = _result_details(document, form)
    await _discard_attempt(scope)
    return result


async def _save_result(
    scope: dict[str, ObjectId], document: dict, result: FormResult, data: FormAttemptSubmit, form: dict,
) -> tuple[FormResult, bool]:
    responses = db["form_responses"]
    if not responses.write_concern.acknowledged:
        raise InvalidOperation("Saving a form response requires an acknowledged write.")
    try:
        await responses.insert_one(document)
    except PyMongoError:
        # An insert may have succeeded before its acknowledgment was lost, or another request may have won.
        saved = await responses.find_one({**scope, **current_results_filter(document["results_revision"])})
        if saved is None:
            raise
        return await _replay_result(scope, saved, data, form), False
    await _discard_attempt(scope)
    return result, True


async def submit_form_attempt(
    user_id: PyObjectId, form_id: PyObjectId, attempt_id: PyObjectId, data: FormAttemptSubmit,
) -> tuple[FormResult, bool]:
    form_doc = await get_item(user_id, TypesEnum.form, form_id, not_found_detail="Form not found")
    await resume_form_cleanup(form_doc)
    revision = form_doc.get("results_revision", 0)
    scope = {**_response_scope(user_id, form_id), "_id": ObjectId(attempt_id)}
    response_scope = {**scope, **current_results_filter(revision)}
    responses = db["form_responses"]
    existing = await responses.find_one(response_scope)
    attempt = None
    if existing is None:
        attempt = await db[FORM_ATTEMPTS_COLLECTION].find_one(scope)
        if attempt is None:
            # Another request may have saved the response and removed the attempt since the first read.
            existing = await responses.find_one(response_scope)
    if existing is not None:
        return await finish_on_cancel(_replay_result(scope, existing, data, form_doc)), False
    if attempt is None:
        raise ApiError(status_code=404, detail="Attempt not found", code="attempt_not_found")
    if attempt.get("results_revision", 0) != revision:
        raise ApiError(status_code=409, detail="This attempt was invalidated. Start a new attempt.", code="attempt_invalidated")

    now = datetime.now(timezone.utc)
    if now >= attempt["expires_at"]:
        raise ApiError(status_code=410, detail="This test attempt has expired.", code="attempt_expired")

    form = FormDB.model_validate(form_doc)
    if not form.questions or attempt["questions_version"] != form.questions_version:
        raise ApiError(status_code=409, detail="The form's questions changed. Start a new attempt.", code="attempt_questions_changed")
    submission = FormResponseCreate(answers=data.answers, questions_version=attempt["questions_version"])
    try:
        validate_response_against_form(submission, form, form_id=form_id, user_id=user_id)
    except ValueError as error:
        raise ApiError(status_code=422, detail=str(error), code="attempt_answers_invalid") from None

    questions = score_questions(form, submission.answers)
    earned_points = sum(question.earned_points for question in questions)
    max_points = sum(question.max_points for question in questions)
    score = float((Decimal(earned_points * 100) / max_points).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))
    # The grace period permits delivery after the deadline without adding test time.
    counted_until = min(now, attempt["deadline"]) if attempt["deadline"] is not None else now
    finish_time = max(0, (counted_until - attempt["started_at"]) // timedelta(seconds=1))
    document = {
        **scope,
        "questions_version": submission.questions_version,
        "results_revision": revision,
        "answers": [answer.model_dump() for answer in submission.answers],
        "earned_points": earned_points,
        "max_points": max_points,
        "score": score,
        "finish_time": finish_time,
        # Use the same timestamp precision in the response as MongoDB stores for later reads.
        "created_at": now.replace(microsecond=now.microsecond // 1000 * 1000),
    }
    result = FormResult.model_validate({**document, "questions": questions})
    # Keep the writer lock through a dispatched write and cleanup even if the request is cancelled.
    return await finish_on_cancel(_save_result(scope, document, result, data, form_doc))
