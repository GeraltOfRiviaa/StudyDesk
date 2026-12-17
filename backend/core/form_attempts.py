from datetime import datetime, timedelta, timezone
from random import shuffle

from bson import ObjectId
from pymongo.errors import InvalidOperation

from core.collections import FORM_ATTEMPTS_COLLECTION
from core.files import finish_on_cancel
from core.form_maintenance import CLEANUP_PROJECTION, resume_form_cleanup
from core.items import get_item
from database import db
from models.form_attempt import AttemptOption, AttemptQuestion, FormAttemptStarted
from models.types import PyObjectId, TypesEnum
from core.api_errors import ApiError


TIMED_SUBMISSION_GRACE = timedelta(seconds=10)
UNTIMED_ATTEMPT_LIFETIME = timedelta(hours=24)

# Select just the fields needed to start a test, including only public fields inside the arrays.
ATTEMPT_FORM_PROJECTION = {
    **CLEANUP_PROJECTION,
    "title": 1,
    "description": 1,
    "questions_version": 1,
    "time_to_finish": 1,
    "questions.id": 1,
    "questions.title": 1,
    "questions.input_type": 1,
    "questions.options.id": 1,
    "questions.options.answer": 1,
    "questions.options.description": 1,
}


def shuffled_questions(questions: list[dict]) -> list[AttemptQuestion]:
    # Shuffle new lists so the order in the loaded form stays intact.
    result = []
    for question in questions:
        options = [AttemptOption.model_validate(option) for option in question["options"]]
        shuffle(options)
        result.append(AttemptQuestion(
            id=question["id"], title=question["title"], input_type=question["input_type"], options=options,
        ))
    shuffle(result)
    return result


async def start_form_attempt(user_id: PyObjectId, form_id: PyObjectId) -> FormAttemptStarted:
    form = await get_item(
        user_id, TypesEnum.form, form_id, not_found_detail="Form not found", projection=ATTEMPT_FORM_PROJECTION,
    )
    await resume_form_cleanup(form)
    stored_questions = form.get("questions")
    if not stored_questions:
        raise ApiError(status_code=409, detail="A form must have questions before it can be started.", code="form_questions_required")

    questions = shuffled_questions(stored_questions)
    attempt_id = ObjectId()
    attempts = db[FORM_ATTEMPTS_COLLECTION]
    if not attempts.write_concern.acknowledged:
        raise InvalidOperation("Starting a form attempt requires an acknowledged write.")

    # Match MongoDB's millisecond precision so the client sees the same times stored for submission.
    started_at = datetime.now(timezone.utc)
    started_at = started_at.replace(microsecond=started_at.microsecond // 1000 * 1000)
    time_limit = form.get("time_to_finish")
    if time_limit is None:
        deadline = None
        expires_at = started_at + UNTIMED_ATTEMPT_LIFETIME
    else:
        deadline = started_at + timedelta(seconds=time_limit)
        expires_at = deadline + TIMED_SUBMISSION_GRACE

    result = FormAttemptStarted(
        attempt_id=attempt_id,
        form_id=form["_id"],
        title=form["title"],
        description=form.get("description"),
        questions_version=form.get("questions_version", 1),
        started_at=started_at,
        deadline=deadline,
        expires_at=expires_at,
        questions=questions,
    )
    # Keep the writer lock through the dispatched insert even if the request is cancelled.
    await finish_on_cancel(attempts.insert_one({
        "_id": attempt_id,
        "user_id": ObjectId(user_id),
        "form_id": form["_id"],
        "questions_version": result.questions_version,
        "results_revision": form.get("results_revision", 0),
        "started_at": started_at,
        "deadline": deadline,
        "expires_at": expires_at,
    }))
    return result


async def abandon_form_attempt(user_id: PyObjectId, form_id: PyObjectId, attempt_id: PyObjectId) -> None:
    form = await get_item(
        user_id, TypesEnum.form, form_id, not_found_detail="Form not found", projection=CLEANUP_PROJECTION,
    )
    await resume_form_cleanup(form)
    removed = await finish_on_cancel(db[FORM_ATTEMPTS_COLLECTION].delete_one({
        "_id": ObjectId(attempt_id), "form_id": form["_id"], "user_id": form["user_id"],
    }))
    if not removed.acknowledged:
        raise InvalidOperation("Could not confirm attempt abandonment.")
