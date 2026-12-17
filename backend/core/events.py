from collections.abc import Iterator, Sequence
from datetime import date, datetime, timezone
from heapq import nsmallest
from typing import TypeVar

from bson import ObjectId
from fastapi.concurrency import run_in_threadpool
from pydantic import ValidationError
from pydantic_core import PydanticCustomError
from pymongo import ReturnDocument

from core.collections import ITEM_COLLECTIONS
from core.event_occurrences import EventOccurrence, get_next_occurrence, get_occurrences, is_occurrence_date, validate_occurrence_range
from core.items import get_item, prepare_item_create
from core.pagination import CursorBoundary, InvalidCursor, cursor_fingerprint, decode_cursor, encode_cursor
from core.search import normalize_tag_filter, tag_filter_query
from core.tags import validate_tag_ids
from database import db
from models.event import EventCreate, EventDB, EventOccurrencePublic, EventPublic, EventUpdate
from models.types import MAX_EVENT_EXCEPTIONS, PyObjectId, TagMatch, TypesEnum
from core.api_errors import ApiError, validation_details


EVENTS_COLLECTION = ITEM_COLLECTIONS[TypesEnum.event]
EVENT_NOT_FOUND = "Event not found"
MAX_RANGE_EVENTS = 250
MAX_RANGE_OCCURRENCES = 20_000
RANGE_QUERY_TIMEOUT_MS = 3_000
events_collection = db[EVENTS_COLLECTION]
EventModel = TypeVar("EventModel", bound=EventPublic)


def _read_model(document: dict, model: type[EventModel]) -> EventModel:
    try:
        return model.model_validate(document)
    except ValidationError:
        # A document that fails validation is a server-side problem. Keep stored data out of errors.
        raise ApiError(status_code=503, detail="Could not read event data", code="event_read_failed") from None


async def read_event(user_id: PyObjectId, event_id: PyObjectId) -> EventDB:
    document = await get_item(user_id, TypesEnum.event, event_id, not_found_detail=EVENT_NOT_FOUND)
    return _read_model(document, EventDB)


def _check_occurrence_date(event: EventPublic, occurrence_date: date) -> None:
    if not is_occurrence_date(event, occurrence_date):
        raise ApiError(status_code=422, detail=f"{occurrence_date.isoformat()} is not an occurrence of this event", code="event_date_not_occurrence")


def _validate_new_exclusions(event: EventPublic, previous: Sequence[date] = ()) -> None:
    # A rule change can make an existing exclusion stale. Validate only dates being added.
    retained = set(previous)
    for occurrence_date in event.exceptions:
        if occurrence_date not in retained:
            _check_occurrence_date(event, occurrence_date)


async def create_event(user_id: PyObjectId, data: EventCreate) -> ObjectId:
    fields = await prepare_item_create(user_id, data.title, data.tags)
    event = EventDB.model_validate({**data.model_dump(), **fields, "_id": ObjectId()})
    _validate_new_exclusions(event)
    result = await events_collection.insert_one(event.to_mongo())
    return result.inserted_id


async def update_event(user_id: PyObjectId, event_id: PyObjectId, data: EventUpdate) -> EventDB:
    stored = await read_event(user_id, event_id)
    try:
        event = data.apply_to(stored)
    except ValidationError as error:
        issue = validation_details(error.errors(include_input=False, include_url=False))[0]
        raise ApiError(422, issue["msg"], code=issue["type"], params=issue.get("ctx")) from None
    except PydanticCustomError as error:
        raise ApiError(422, str(error), code=error.type) from None
    except ValueError as error:
        raise ApiError(status_code=422, detail=str(error), code="event_occurrence_invalid") from None

    _validate_new_exclusions(event, stored.exceptions)
    if "tags" in data.model_fields_set:
        await validate_tag_ids(user_id, event.tags)

    # Serialize the complete merged rule, but write only supplied fields and the server timestamp.
    document = event.to_mongo()
    changes = {field: document[field] for field in data.model_fields_set}
    changes["updated_at"] = datetime.now(timezone.utc)
    return await _write_event(user_id, event_id, {"$set": changes})


async def change_exclusion(
    user_id: PyObjectId, event_id: PyObjectId, occurrence_date: date, *, exclude: bool,
) -> EventDB:
    event = await read_event(user_id, event_id)
    already_excluded = occurrence_date in event.exceptions
    if exclude and event.repetition is None:
        raise ApiError(status_code=422, detail="Only repeating events can have exclusions", code="event_exclusions_require_recurrence")

    # A saved exclusion can be removed even when the current rule no longer produces that date.
    if not already_excluded:
        _check_occurrence_date(event, occurrence_date)
    if exclude == already_excluded:
        return event
    if exclude and len(event.exceptions) >= MAX_EVENT_EXCEPTIONS:
        raise ApiError(status_code=422, detail=f"An event can have at most {MAX_EVENT_EXCEPTIONS} exclusions", code="event_exclusion_limit", params={"limit": MAX_EVENT_EXCEPTIONS})

    operator = "$addToSet" if exclude else "$pull"
    return await _write_event(user_id, event_id, {
        operator: {"exceptions": occurrence_date.isoformat()},
        "$set": {"updated_at": datetime.now(timezone.utc)},
    })


async def _write_event(user_id: PyObjectId, event_id: PyObjectId, update: dict) -> EventDB:
    document = await events_collection.find_one_and_update(
        {"_id": ObjectId(event_id), "user_id": ObjectId(user_id)},
        update,
        return_document=ReturnDocument.AFTER,
    )
    if document is None:
        raise ApiError(status_code=404, detail=EVENT_NOT_FOUND, code="event_not_found")
    return _read_model(document, EventDB)


async def occurrence_page(
    user_id: PyObjectId, range_start: datetime, range_end: datetime, limit: int, cursor: str | None,
    *, tags: list[PyObjectId] | None = None, match: TagMatch | None = None,
) -> tuple[list[EventOccurrencePublic], str | None]:
    try:
        range_start, range_end = validate_occurrence_range(range_start, range_end)
    except ValueError as error:
        raise ApiError(status_code=422, detail=str(error), code="event_occurrence_invalid") from None

    owner = ObjectId(user_id)
    tag_ids, match = normalize_tag_filter(tags, match)
    # Keep cursors already issued to unfiltered callers valid.
    tag_context = {"tags": list(map(str, tag_ids)), "match": match} if match is not None else {}
    fingerprint = cursor_fingerprint(
        mode="event_occurrences", owner=str(owner), range_start=range_start.isoformat(), range_end=range_end.isoformat(),
        **tag_context,
    )
    after = None
    if cursor is not None:
        boundary = decode_cursor(cursor, fingerprint, text_limit=None)
        if not isinstance(boundary.value, datetime) or boundary.value >= range_end:
            raise InvalidCursor
        after = (boundary.value, str(boundary.item_id))
        # Once the cursor is inside the window, earlier starts cannot appear on the next page.
        range_start = max(range_start, boundary.value)

    projection = {"_id": 1, **{name: 1 for name in EventPublic.model_fields if name != "id"}}
    query = {**_candidate_query(owner, range_start, range_end), **tag_filter_query(tag_ids, match)}
    async with events_collection.find(
        query, projection, max_time_ms=RANGE_QUERY_TIMEOUT_MS,
    ).limit(MAX_RANGE_EVENTS + 1) as documents:
        candidates = await documents.to_list(length=MAX_RANGE_EVENTS + 1)
    if len(candidates) > MAX_RANGE_EVENTS:
        raise ApiError(status_code=422, detail=f"Range matches more than {MAX_RANGE_EVENTS} candidate events", code="event_range_limit", params={"limit": MAX_RANGE_EVENTS})

    page = await run_in_threadpool(_calculate_page, candidates, range_start, range_end, limit, after)
    next_cursor = None
    if len(page) > limit:
        last, _ = page[limit - 1]
        next_cursor = encode_cursor(CursorBoundary(last.start_time, ObjectId(last.event_id)), fingerprint)
    return [_occurrence_response(occurrence, event) for occurrence, event in page[:limit]], next_cursor


async def next_occurrence(user_id: PyObjectId, event_id: PyObjectId) -> EventOccurrencePublic | None:
    event = await read_event(user_id, event_id)
    try:
        occurrence = await run_in_threadpool(get_next_occurrence, event, datetime.now(timezone.utc))
    except ValueError as error:
        raise ApiError(status_code=422, detail=str(error), code="event_occurrence_invalid") from None
    return _occurrence_response(occurrence, event) if occurrence is not None else None


def _candidate_query(owner: ObjectId, range_start: datetime, range_end: datetime) -> dict:
    # BSON drops sub-millisecond precision. When the end is between ticks, include its lower tick.
    start_operator = "$lte" if range_end.microsecond % 1000 else "$lt"
    point_operator = "$gt" if range_start.microsecond % 1000 else "$gte"

    # A local date's final start can fall on the following UTC date. Midnight two days after the
    # inclusive cutoff is a safe upper bound. An open-ended series has no latest possible start.
    cutoff = {"$dateFromString": {
        "dateString": "$repetition.until", "format": "%Y-%m-%d", "onNull": None, "onError": None,
    }}
    latest_start = {"$cond": [
        {"$eq": [{"$ifNull": ["$repetition", None]}, None]},
        {"$convert": {"input": "$start_time", "to": "date", "onError": None, "onNull": None}},
        {"$add": [cutoff, 2 * 24 * 60 * 60 * 1000]},
    ]}
    duration = {"$convert": {"input": "$duration_minutes", "to": "long", "onError": None, "onNull": None}}
    is_point = {"$eq": [{"$ifNull": ["$duration_minutes", None]}, None]}
    # Compare elapsed milliseconds instead of adding huge durations to BSON datetimes.
    overlaps = {"$let": {"vars": {"latest": latest_start, "duration": duration}, "in": {
        "$or": [
            {"$eq": ["$$latest", None]},
            {"$cond": [
                is_point,
                {point_operator: ["$$latest", range_start]},
                {"$or": [
                    # Keep malformed stored values for Pydantic to report instead of silently dropping them.
                    {"$eq": ["$$duration", None]},
                    {"$gt": [{"$multiply": ["$$duration", 60_000]}, {"$subtract": [range_start, "$$latest"]}]},
                ]},
            ]},
        ],
    }}}
    return {"user_id": owner, "start_time": {start_operator: range_end}, "$expr": overlaps}


def _calculate_page(
    documents: list[dict], range_start: datetime, range_end: datetime, limit: int,
    after: tuple[datetime, str] | None,
) -> list[tuple[EventOccurrence, EventPublic]]:
    def candidates() -> Iterator[tuple[EventOccurrence, EventPublic]]:
        expanded = 0
        for document in documents:
            event = _read_model(document, EventPublic)
            try:
                occurrences = get_occurrences(event, range_start, range_end)
            except ValueError as error:
                raise ApiError(status_code=422, detail=str(error), code="event_occurrence_invalid") from None
            expanded += len(occurrences)
            if expanded > MAX_RANGE_OCCURRENCES:
                raise ApiError(status_code=422, detail=f"Range expands to more than {MAX_RANGE_OCCURRENCES:,} occurrences", code="event_occurrence_limit", params={"limit": MAX_RANGE_OCCURRENCES})
            for occurrence in occurrences:
                if after is None or (occurrence.start_time, occurrence.event_id) > after:
                    yield occurrence, event

    # Keep a bounded heap rather than materializing all occurrences across every event.
    return nsmallest(limit + 1, candidates(), key=lambda entry: (entry[0].start_time, entry[0].event_id))


def _occurrence_response(occurrence: EventOccurrence, event: EventPublic) -> EventOccurrencePublic:
    return EventOccurrencePublic(
        event_id=occurrence.event_id, occurrence_date=occurrence.occurrence_date,
        start_time=occurrence.start_time, end_time=occurrence.end_time,
        title=event.title, description=event.description, tags=event.tags, timezone=event.timezone,
        reminders=event.reminders, is_repeating=event.repetition is not None,
    )
