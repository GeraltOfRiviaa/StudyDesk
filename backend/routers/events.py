import logging
from contextlib import contextmanager
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Query, Response, Security
from fastapi.security import APIKeyCookie
from pydantic import AwareDatetime
from pymongo.errors import PyMongoError

from core import events
from core.api_errors import ApiError
from core.event_occurrences import MAX_RANGE_DAYS
from core.items import delete_item
from core.pagination import HAS_MORE_HEADER, NEXT_CURSOR_HEADER
from core.search import ItemSort, TagMatch, filtered_item_page
from core.security import get_account_writer, get_current_user
from models.event import (
    EventCreate, EventCreated, EventDeleted, EventError, EventListItem, EventObjectId,
    EventOccurrencePublic, EventPublic, EventUpdate, EventValidationResponse,
)
from models.types import EventDate, PyObjectId, Title, TypesEnum
from models.users import UserPublic


logger = logging.getLogger(__name__)
# This dependency documents the cookie in OpenAPI. The shared dependencies authenticate it.
session_cookie = APIKeyCookie(name="access_token", scheme_name="SessionCookie", auto_error=False)
router = APIRouter(
    prefix="/events", tags=["Events"], dependencies=[Security(session_cookie)],
    responses={401: {"model": EventError, "description": "A valid access_token cookie is required"}},
)
AUTH_ORIGIN = {"model": EventError, "description": "The request origin is not allowed"}
NOT_FOUND = {"model": EventError, "description": "The event is missing or belongs to another user"}
INVALID_TAGS = {"model": EventError, "description": "A supplied tag is missing or belongs to another user"}
DATABASE_ERROR = {"model": EventError, "description": "The event operation could not be completed or confirmed"}
PAGINATION_HEADERS = {"headers": {
    HAS_MORE_HEADER: {"description": "Whether another page exists", "schema": {"type": "boolean"}},
    NEXT_CURSOR_HEADER: {"description": "Cursor for the next page, when available", "schema": {"type": "string"}},
}}


@contextmanager
def _database_operation(code: str, detail: str):
    try:
        yield
    except PyMongoError as error:
        logger.warning("Events database operation failed (%s)", type(error).__name__)
        raise ApiError(status_code=503, detail=detail, code=code) from None


def _set_page_headers(response: Response, next_cursor: str | None) -> None:
    response.headers[HAS_MORE_HEADER] = str(next_cursor is not None).lower()
    if next_cursor is not None:
        response.headers[NEXT_CURSOR_HEADER] = next_cursor


@router.post("/", status_code=201, response_model=EventCreated, responses={
    400: INVALID_TAGS, 403: AUTH_ORIGIN, 503: DATABASE_ERROR,
    422: {"model": EventValidationResponse, "description": "Invalid event fields or exclusion dates"},
})
async def create_event(data: EventCreate, user: UserPublic = Depends(get_account_writer)):
    with _database_operation("event_create_unconfirmed", "Could not confirm event creation. Check your events before retrying."):
        inserted_id = await events.create_event(user.id, data)
    return {"inserted_id": inserted_id}


@router.get("/", response_model=list[EventListItem], responses={
    200: PAGINATION_HEADERS, 503: DATABASE_ERROR,
    400: {"model": EventError, "description": "Invalid tag filter combination"},
    422: {"model": EventValidationResponse, "description": "Invalid filters or cursor"},
})
async def list_events(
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
    with _database_operation("event_list_failed", "Could not list events. Try again."):
        documents, next_cursor = await filtered_item_page(
            user.id, [events.EVENTS_COLLECTION], q, ids, tags, match, limit, cursor, sort, order,
        )
    _set_page_headers(response, next_cursor)
    return documents


# Register the static route before /{event_id}, which would treat "occurrences" as an ID.
@router.get("/occurrences", response_model=list[EventOccurrencePublic], responses={
    200: PAGINATION_HEADERS, 400: {"model": EventError, "description": "Invalid tag filter combination"},
    503: DATABASE_ERROR,
    422: {"model": EventValidationResponse, "description": "Invalid UTC bounds, cursor, or calculation limit exceeded"},
})
async def list_occurrences(
    response: Response,
    range_start: Annotated[AwareDatetime, Query(description="Inclusive UTC range start")],
    range_end: Annotated[AwareDatetime, Query(description=f"Exclusive UTC range end, within {MAX_RANGE_DAYS} days")],
    limit: Annotated[int, Query(ge=1, le=250)] = 100,
    cursor: str | None = None,
    tags: Annotated[list[PyObjectId] | None, Query(max_length=100)] = None,
    match: TagMatch | None = None,
    user: UserPublic = Depends(get_current_user),
):
    with _database_operation("event_occurrences_failed", "Could not read event occurrences. Try again."):
        occurrences, next_cursor = await events.occurrence_page(
            user.id, range_start, range_end, limit, cursor, tags=tags, match=match,
        )
    _set_page_headers(response, next_cursor)
    return occurrences


@router.get("/{event_id}/next-occurrence", response_model=EventOccurrencePublic | None, responses={
    404: NOT_FOUND, 503: DATABASE_ERROR,
    422: {"model": EventValidationResponse, "description": "Invalid event ID or occurrence calculation limit exceeded"},
})
async def get_next_occurrence(
    event_id: EventObjectId, response: Response, user: UserPublic = Depends(get_current_user),
):
    """Return the next occurrence that starts at or after the current UTC time."""
    with _database_operation("event_next_failed", "Could not read the next event occurrence. Try again."):
        occurrence = await events.next_occurrence(user.id, event_id)
    response.headers["Cache-Control"] = "no-store"
    return occurrence


@router.get("/{event_id}", response_model=EventPublic, responses={404: NOT_FOUND, 503: DATABASE_ERROR})
async def get_event(event_id: EventObjectId, user: UserPublic = Depends(get_current_user)):
    with _database_operation("event_detail_failed", "Could not read the event. Try again."):
        return await events.read_event(user.id, event_id)


@router.patch("/{event_id}", response_model=EventPublic, responses={
    400: INVALID_TAGS, 403: AUTH_ORIGIN, 404: NOT_FOUND, 503: DATABASE_ERROR,
    422: {"model": EventValidationResponse, "description": "Invalid event patch or merged series"},
})
async def update_event(event_id: EventObjectId, data: EventUpdate, user: UserPublic = Depends(get_account_writer)):
    with _database_operation("event_update_unconfirmed", "Could not confirm the event update. Refresh the event before retrying."):
        return await events.update_event(user.id, event_id, data)


@router.delete("/{event_id}", response_model=EventDeleted, responses={403: AUTH_ORIGIN, 404: NOT_FOUND, 503: DATABASE_ERROR})
async def delete_event(event_id: EventObjectId, user: UserPublic = Depends(get_account_writer)):
    with _database_operation("event_delete_interrupted", "Event deletion was interrupted. Some links may already be deleted. Retry to finish."):
        deleted = await delete_item(user.id, TypesEnum.event, event_id, not_found_detail=events.EVENT_NOT_FOUND)
    return {"deleted": deleted}


EXCLUSION_RESPONSES = {
    403: AUTH_ORIGIN, 404: NOT_FOUND, 503: DATABASE_ERROR,
    422: {"model": EventValidationResponse, "description": "Invalid local occurrence date or exclusion limit exceeded"},
}
OccurrenceDatePath = Annotated[EventDate, Path(description="Occurrence date in the event's local timezone")]


@router.put("/{event_id}/exceptions/{occurrence_date}", response_model=EventPublic, responses=EXCLUSION_RESPONSES)
async def exclude_occurrence(
    event_id: EventObjectId, occurrence_date: OccurrenceDatePath, user: UserPublic = Depends(get_account_writer),
):
    with _database_operation("event_exclusion_unconfirmed", "Could not confirm the exclusion. Refresh the event before retrying."):
        return await events.change_exclusion(user.id, event_id, occurrence_date, exclude=True)


@router.delete("/{event_id}/exceptions/{occurrence_date}", response_model=EventPublic, responses=EXCLUSION_RESPONSES)
async def restore_occurrence(
    event_id: EventObjectId, occurrence_date: OccurrenceDatePath, user: UserPublic = Depends(get_account_writer),
):
    with _database_operation("event_restore_unconfirmed", "Could not confirm the restoration. Refresh the event before retrying."):
        return await events.change_exclusion(user.id, event_id, occurrence_date, exclude=False)
