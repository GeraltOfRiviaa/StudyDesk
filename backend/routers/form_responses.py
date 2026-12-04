import logging
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pymongo.errors import PyMongoError

from core.form_responses import get_form_result, list_form_results, submit_form_attempt
from core.form_maintenance import reset_form_results
from core.security import get_account_writer, get_current_user
from models.form_response import FormAttemptSubmit, FormResult, PaginatedFormResults
from models.types import MAX_BSON_INT64, PyObjectId
from models.users import UserPublic


router = APIRouter(prefix="/forms", tags=["Form Responses"])
logger = logging.getLogger(__name__)


@router.post(
    "/{form_id}/attempts/{attempt_id}/submit", status_code=201, response_model=FormResult,
    responses={200: {"model": FormResult, "description": "Previously submitted with the same selections"}},
)
async def submit_attempt(
    form_id: PyObjectId,
    attempt_id: PyObjectId,
    data: FormAttemptSubmit,
    response: Response,
    user: UserPublic = Depends(get_account_writer),
) -> FormResult:
    try:
        result, created = await submit_form_attempt(user.id, form_id, attempt_id, data)
    except PyMongoError:
        logger.exception("Could not confirm submission for user %s, attempt %s", user.id, attempt_id)
        raise HTTPException(status_code=503, detail="Could not confirm submission. Retry with the same answers.") from None
    response.status_code = 201 if created else 200
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get("/{form_id}/responses", response_model=PaginatedFormResults)
async def list_responses(
    form_id: PyObjectId,
    response: Response,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
    cursor: str | None = None,
    user: UserPublic = Depends(get_current_user),
) -> PaginatedFormResults:
    result = await list_form_results(user.id, form_id, limit=limit, cursor=cursor)
    response.headers["Cache-Control"] = "no-store"
    return result


@router.delete("/{form_id}/responses", status_code=204)
async def reset_responses(
    form_id: PyObjectId,
    expected_results_revision: Annotated[int, Query(ge=0, le=MAX_BSON_INT64)],
    user: UserPublic = Depends(get_account_writer),
) -> None:
    try:
        await reset_form_results(user.id, form_id, expected_results_revision)
    except PyMongoError:
        logger.exception("Could not confirm results reset for user %s, form %s", user.id, form_id)
        raise HTTPException(status_code=503, detail="Could not finish resetting results. Retry the same reset.") from None


@router.get("/{form_id}/responses/{response_id}", response_model=FormResult)
async def get_response(
    form_id: PyObjectId, response_id: PyObjectId, response: Response, user: UserPublic = Depends(get_current_user),
) -> FormResult:
    result = await get_form_result(user.id, form_id, response_id)
    response.headers["Cache-Control"] = "no-store"
    return result
