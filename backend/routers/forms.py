import logging
from typing import Annotated, Literal

from bson import ObjectId
from fastapi import APIRouter, Depends, Query, Response
from pymongo import ReturnDocument
from pymongo.errors import PyMongoError

from core.collections import ITEM_COLLECTIONS
from core.form_attempts import abandon_form_attempt, start_form_attempt
from core.form_maintenance import CLEANUP_PROJECTION, replace_form_questions, resume_form_cleanup
from core.items import delete_item, get_item, prepare_item_create, prepare_item_update
from core.pagination import HAS_MORE_HEADER, NEXT_CURSOR_HEADER
from core.search import ItemSort, TagMatch, filtered_item_page
from core.security import get_account_writer, get_current_user
from database import db
from models.form import (
    EmptyFormCreate, FormCreated, FormDeleted, FormListItem, FormMetadataUpdate, FormPublic, FormQuestionsReplace,
)
from models.form_attempt import FormAttemptStarted
from models.form_errors import (
    FORM_AUTH_REQUIRED, FORM_ORIGIN_REJECTED, FormError, FormQuestionEditError, FormValidationError,
)
from models.types import PyObjectId, Title, TypesEnum
from models.users import UserPublic
from core.api_errors import ApiError


router = APIRouter(prefix="/forms", tags=["Forms"], responses={401: FORM_AUTH_REQUIRED})
logger = logging.getLogger(__name__)
forms_collection = db[ITEM_COLLECTIONS[TypesEnum.form]]


@router.post("/", status_code=201, response_model=FormCreated, responses={
    400: {"model": FormError, "description": "A supplied tag was not found or is not owned by the caller"},
    403: FORM_ORIGIN_REJECTED,
})
async def create_form(data: EmptyFormCreate, user: UserPublic = Depends(get_account_writer)):
    doc = await prepare_item_create(user.id, data.title, data.tags)
    doc.update(
        description=data.description,
        time_to_finish=data.time_to_finish,
        questions=[],
        questions_version=1,
    )
    result = await forms_collection.insert_one(doc)
    return {"inserted_id": result.inserted_id}


@router.get("/", response_model=list[FormListItem], responses={
    200: {"headers": {
        HAS_MORE_HEADER: {"description": "Whether another page exists", "schema": {"type": "boolean"}},
        NEXT_CURSOR_HEADER: {"description": "Cursor for the next page, when available", "schema": {"type": "string"}},
    }},
    400: {"model": FormError, "description": "Invalid tag filter combination"},
    422: {"model": FormValidationError, "description": "Invalid filters or cursor"},
})
async def list_forms(
    response: Response,
    q: Annotated[Title | None, Query()] = None,
    ids: Annotated[list[PyObjectId] | None, Query(max_length=100)] = None,
    tags: Annotated[list[PyObjectId] | None, Query(max_length=100)] = None,
    match: TagMatch | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    cursor: str | None = None,
    sort: ItemSort = "updated_at",
    order: Literal["asc", "desc"] = "desc",
    user: UserPublic = Depends(get_current_user),
):
    docs, next_cursor = await filtered_item_page(
        user.id, [ITEM_COLLECTIONS[TypesEnum.form]], q, ids, tags, match, limit, cursor, sort, order,
    )
    response.headers[HAS_MORE_HEADER] = str(next_cursor is not None).lower()
    if next_cursor is not None:
        response.headers[NEXT_CURSOR_HEADER] = next_cursor
    return docs


@router.get("/{form_id}", response_model=FormPublic, responses={
    404: {"model": FormError, "description": "Form not found"},
})
async def get_form(form_id: PyObjectId, user: UserPublic = Depends(get_current_user)):
    return await get_item(user.id, TypesEnum.form, form_id, not_found_detail="Form not found")


@router.post("/{form_id}/attempts", status_code=201, response_model=FormAttemptStarted, responses={
    403: FORM_ORIGIN_REJECTED,
    404: {"model": FormError, "description": "Form not found"},
    409: {"model": FormError, "description": "The form has no questions"},
    503: {"model": FormError, "description": "Could not confirm the attempt start"},
})
async def start_attempt(
    form_id: PyObjectId, response: Response, user: UserPublic = Depends(get_account_writer),
) -> FormAttemptStarted:
    try:
        attempt = await start_form_attempt(user.id, form_id)
    except PyMongoError:
        logger.exception("Could not confirm attempt start for user %s, form %s", user.id, form_id)
        raise ApiError(status_code=503, detail="Could not confirm the attempt start. Try again.", code="form_attempt_start_unconfirmed") from None
    response.headers["Cache-Control"] = "no-store"
    return attempt


@router.patch("/{form_id}", response_model=FormPublic, responses={
    400: {"model": FormError, "description": "A supplied tag was not found or is not owned by the caller"},
    403: FORM_ORIGIN_REJECTED,
    404: {"model": FormError, "description": "Form not found"},
    503: {"model": FormError, "description": "Could not confirm the form update"},
})
async def update_form(form_id: PyObjectId, data: FormMetadataUpdate, user: UserPublic = Depends(get_account_writer)):
    try:
        form = await get_item(
            user.id, TypesEnum.form, form_id, not_found_detail="Form not found", projection=CLEANUP_PROJECTION,
        )
        await resume_form_cleanup(form)
        query = {"_id": ObjectId(form_id), "user_id": ObjectId(user.id)}
        changes = await prepare_item_update(user.id, data)
        result = await forms_collection.find_one_and_update(query, {"$set": changes}, return_document=ReturnDocument.AFTER)
    except PyMongoError:
        logger.exception("Could not confirm metadata update for user %s, form %s", user.id, form_id)
        raise ApiError(
            status_code=503, detail="Could not confirm the form update. Refresh the form before retrying.",
            code="form_update_unconfirmed",
        ) from None
    if result is None:
        raise ApiError(status_code=404, detail="Form not found", code="form_not_found")
    return result


@router.put("/{form_id}/questions", response_model=FormPublic, responses={
    403: FORM_ORIGIN_REJECTED,
    404: {"model": FormError, "description": "Form not found"},
    409: {"model": FormQuestionEditError, "description": "Confirmation required, stale version, or form data conflict"},
    503: {"model": FormError, "description": "Could not finish the question edit"},
})
async def replace_questions(
    form_id: PyObjectId, data: FormQuestionsReplace, user: UserPublic = Depends(get_account_writer),
):
    try:
        return await replace_form_questions(user.id, form_id, data)
    except PyMongoError:
        logger.exception("Could not confirm question edit for user %s, form %s", user.id, form_id)
        raise ApiError(
            status_code=503, detail="Could not finish the question edit. Retry to finish cleanup.",
            code="form_edit_interrupted",
        ) from None


@router.delete("/{form_id}/attempts/{attempt_id}", status_code=204, responses={
    403: FORM_ORIGIN_REJECTED,
    404: {"model": FormError, "description": "Form not found"},
    503: {"model": FormError, "description": "Could not confirm attempt abandonment"},
})
async def abandon_attempt(
    form_id: PyObjectId, attempt_id: PyObjectId, user: UserPublic = Depends(get_account_writer),
) -> None:
    try:
        await abandon_form_attempt(user.id, form_id, attempt_id)
    except PyMongoError:
        logger.exception("Could not confirm abandonment for user %s, attempt %s", user.id, attempt_id)
        raise ApiError(status_code=503, detail="Could not confirm attempt abandonment. Try again.", code="form_attempt_abandon_unconfirmed") from None


@router.delete("/{form_id}", response_model=FormDeleted, responses={
    403: FORM_ORIGIN_REJECTED,
    404: {"model": FormError, "description": "Form not found"},
    409: {"model": FormError, "description": "A response for the form has an inconsistent owner"},
    503: {"model": FormError, "description": "Could not finish deleting the form"},
})
async def delete_form(form_id: PyObjectId, user: UserPublic = Depends(get_account_writer)):
    try:
        deleted = await delete_item(user.id, TypesEnum.form, form_id, not_found_detail="Form not found")
    except PyMongoError:
        logger.exception("Form deletion interrupted for user %s, form %s", user.id, form_id)
        raise ApiError(
            status_code=503,
            detail="Form deletion was interrupted. Some dependencies may already be deleted. Retry to finish.",
            code="form_delete_interrupted",
        ) from None
    return {"deleted": deleted}
