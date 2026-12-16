import logging
from datetime import datetime, timedelta, timezone

from bson import ObjectId
from fastapi import HTTPException
from pydantic import ValidationError
from pymongo import ReturnDocument
from pymongo.errors import PyMongoError

from core import container_writes
from core.async_work import finish_on_cancel
from core.container_layout import LayoutPlanningError, PlannedMove, overlaps, plan_breakpoint
from core.container_writes import PendingCreate, PendingUpdate
from core.items import get_item
from core.pagination import cursor_fingerprint
from core.tags import validate_tag_ids
from database import db
from models.container import (
    BREAKPOINTS,
    MAX_CONTAINERS_PER_USER,
    Breakpoint,
    ContainerCreate,
    ContainerCreateRequest,
    ContainerDB,
    ContainerLayout,
    ContainerLayoutBatch,
    ContainerLayoutConflict,
    ContainerLayoutInterrupted,
    ContainerLayoutStep,
    ContainerLayoutVersions,
    ContainerPublic,
    ContainerSettings,
    ContainerSettingsUpdate,
    ContainerSnapshot,
    ContainerUpdate,
)
from core.api_errors import ApiError, validation_details


logger = logging.getLogger(__name__)
CONTAINER_NOT_FOUND = "Container not found."


def _owned_id(owner: ObjectId, container_id: str) -> dict:
    return {"_id": ObjectId(container_id), "user_id": owner}


def _from_mongo(document: dict) -> ContainerDB:
    # Older tag deletions could leave an empty list with a match mode that requires tags.
    if document.get("filter_tags") == [] and document.get("filter_match") in ("any", "all", "exact"):
        document = {**document, "filter_match": None}
    return ContainerDB.model_validate(document)


def _timestamp(previous: datetime | None = None) -> datetime:
    now = datetime.now(timezone.utc)
    now = now.replace(microsecond=now.microsecond // 1000 * 1000)
    return now if previous is None else max(now, previous + timedelta(milliseconds=1))


async def _load_owned(owner: ObjectId) -> list[ContainerDB]:
    documents = await db.containers.find({"user_id": owner}).sort("_id", 1).to_list()
    return [_from_mongo(document) for document in documents]


async def _load_one(owner: ObjectId, container_id: str) -> ContainerDB:
    document = await db.containers.find_one(_owned_id(owner, container_id))
    if document is None:
        raise ApiError(404, CONTAINER_NOT_FOUND, code="container_not_found")
    return _from_mongo(document)


def _versions(containers: list[ContainerDB]) -> ContainerLayoutVersions:
    return ContainerLayoutVersions.model_validate({
        breakpoint: cursor_fingerprint(
            breakpoint=breakpoint,
            rectangles=[(container.id, getattr(container.layout, breakpoint).model_dump()) for container in containers],
        )
        for breakpoint in BREAKPOINTS
    })


def _snapshot(containers: list[ContainerDB]) -> ContainerSnapshot:
    return ContainerSnapshot(
        items=[ContainerPublic.model_validate(container) for container in containers],
        layout_versions=_versions(containers),
    )


def _conflict(code: str, message: str, breakpoint: Breakpoint | None = None) -> HTTPException:
    detail = ContainerLayoutConflict(code=code, message=message, breakpoint=breakpoint)
    return ApiError(409, detail.model_dump(), code=detail.code)


def _interrupted(owner: ObjectId, confirmed: list[ContainerLayoutStep]) -> HTTPException:
    pending = container_writes.pending_writes.get(owner)
    detail = ContainerLayoutInterrupted(
        message="Could not confirm the layout save. Reload the dashboard before retrying.",
        confirmed=confirmed,
        uncertain=pending.layout_step if isinstance(pending, PendingUpdate) else None,
        pending_create_id=pending.container.id if isinstance(pending, PendingCreate) else None,
    )
    return ApiError(503, detail.model_dump(mode="json"), code=detail.code)


async def _check_references(user_id: str, settings: ContainerSettings, fields: set[str]) -> None:
    if "filter_tags" in fields and settings.filter_tags:
        await validate_tag_ids(user_id, settings.filter_tags)
    if "item_id" in fields and settings.item_id is not None:
        await get_item(user_id, settings.type, settings.item_id, projection={"_id": 1})


async def _reconcile(owner: ObjectId) -> None:
    try:
        await container_writes.settle_pending_write(db, owner)
    except PyMongoError as error:
        logger.warning("Container write reconciliation stalled (%s)", type(error).__name__)
        raise _interrupted(owner, []) from None


async def list_containers(user_id: str) -> ContainerSnapshot:
    return _snapshot(await _load_owned(ObjectId(user_id)))


async def read_container(user_id: str, container_id: str) -> ContainerPublic:
    return ContainerPublic.model_validate(await _load_one(ObjectId(user_id), container_id))


async def _insert(owner: ObjectId, container: ContainerDB) -> None:
    try:
        await db.containers.insert_one(container.to_mongo())
    except PyMongoError as error:
        if container_writes.outcome_uncertain(error):
            container_writes.pending_writes[owner] = PendingCreate(container)
            raise ApiError(
                503, f"Could not confirm container creation. Reload before retrying (ID: {container.id}).",
                code="container_create_unconfirmed",
            ) from None
        raise


async def create_container(user_id: str, data: ContainerCreateRequest) -> ContainerPublic:
    owner = ObjectId(user_id)
    container_writes.require_acknowledged_writes(db.containers)
    pending = container_writes.pending_writes.get(owner)
    await _reconcile(owner)
    create = data.model_dump(exclude={"expected_versions"})
    if isinstance(pending, PendingCreate):
        # A retry of the same request returns the recovered insert instead of allocating a second ID.
        original_create = pending.container.model_dump(include=set(ContainerCreate.model_fields))
        if original_create == create:
            return await read_container(user_id, pending.container.id)
    stored = await _load_owned(owner)
    if len(stored) >= MAX_CONTAINERS_PER_USER:
        raise ApiError(409, f"A dashboard can contain at most {MAX_CONTAINERS_PER_USER} containers.", code="container_limit", params={"limit": MAX_CONTAINERS_PER_USER})

    versions = _versions(stored)
    for breakpoint in BREAKPOINTS:
        if getattr(data.expected_versions, breakpoint) != getattr(versions, breakpoint):
            raise _conflict("layout_stale", "The dashboard layout changed. Review before adding.", breakpoint)
    for breakpoint in BREAKPOINTS:
        rectangle = getattr(data.layout, breakpoint)
        if any(overlaps(rectangle, getattr(item.layout, breakpoint)) for item in stored):
            raise _conflict("layout_overlap", "The new container overlaps a saved container.", breakpoint)

    await _check_references(user_id, data, {"filter_tags", "item_id"})
    now = _timestamp()
    container = ContainerDB(**create, id=ObjectId(), user_id=owner, created_at=now, updated_at=now)
    await finish_on_cancel(_insert(owner, container))
    return ContainerPublic.model_validate(container)


async def update_container(user_id: str, container_id: str, data: ContainerSettingsUpdate) -> ContainerPublic:
    owner = ObjectId(user_id)
    container_writes.require_acknowledged_writes(db.containers)
    await _reconcile(owner)
    stored = await _load_one(owner, container_id)
    supplied = data.model_fields_set
    try:
        updated = ContainerUpdate(**data.model_dump(exclude_unset=True)).apply_to(stored)
    except ValidationError as error:
        raise HTTPException(422, validation_details(error.errors(include_url=False, include_input=False))) from None
    await _check_references(user_id, updated, supplied)

    bson_values = updated.to_mongo()
    changes = {field: bson_values[field] for field in supplied}
    changes["updated_at"] = _timestamp(stored.updated_at)
    write = PendingUpdate({**_owned_id(owner, container_id), "updated_at": stored.updated_at}, changes)
    saved = await finish_on_cancel(_write_settings(owner, write))
    if saved is None:
        raise ApiError(409, "The container changed. Reload it before retrying.", code="container_changed")
    return ContainerPublic.model_validate(_from_mongo(saved))


async def _write_settings(owner: ObjectId, write: PendingUpdate) -> dict | None:
    try:
        return await db.containers.find_one_and_update(
            write.selector, {"$set": write.changes}, return_document=ReturnDocument.AFTER,
        )
    except PyMongoError as error:
        # Record the guarded command before cancellation can release the owner's lock.
        if container_writes.outcome_uncertain(error):
            container_writes.pending_writes[owner] = write
            raise ApiError(503, "Could not confirm the container settings update. Reload before retrying.", code="container_update_unconfirmed") from None
        raise


async def delete_container(user_id: str, container_id: str) -> None:
    owner = ObjectId(user_id)
    container_writes.require_acknowledged_writes(db.containers)
    await _reconcile(owner)
    result = await finish_on_cancel(db.containers.delete_one(_owned_id(owner, container_id)))
    if result.deleted_count == 0:
        raise ApiError(404, CONTAINER_NOT_FOUND, code="container_not_found")


def _batch_moves(stored: list[ContainerDB], batch: ContainerLayoutBatch) -> list[PlannedMove]:
    by_id = {container.id: container for container in stored}
    versions = _versions(stored)
    targets: dict[Breakpoint, dict[str, ContainerLayout]] = {breakpoint: {} for breakpoint in BREAKPOINTS}
    for item in batch.items:
        if item.id not in by_id:
            raise ApiError(404, CONTAINER_NOT_FOUND, code="container_not_found")
        try:
            updated = ContainerUpdate(layout=item.layout).apply_to(by_id[item.id])
        except ValidationError as error:
            raise HTTPException(422, validation_details(error.errors(include_url=False, include_input=False))) from None
        for breakpoint in item.layout.model_fields_set:
            targets[breakpoint][item.id] = getattr(updated.layout, breakpoint)

    moves = []
    for breakpoint in BREAKPOINTS:
        if not targets[breakpoint]:
            continue
        if batch.expected_versions[breakpoint] != getattr(versions, breakpoint):
            raise _conflict("layout_stale", "The dashboard layout changed. Reload before saving.", breakpoint)
        try:
            moves.extend(plan_breakpoint(breakpoint, by_id, targets[breakpoint]))
        except LayoutPlanningError as error:
            raise _conflict(error.code, str(error), error.breakpoint) from None
    return moves


async def _write_move(owner: ObjectId, write: PendingUpdate) -> bool:
    try:
        result = await db.containers.update_one(write.selector, {"$set": write.changes})
    except PyMongoError as error:
        if container_writes.outcome_uncertain(error):
            container_writes.pending_writes[owner] = write
        raise
    return result.matched_count == 1


async def save_layouts(user_id: str, batch: ContainerLayoutBatch) -> ContainerSnapshot:
    owner = ObjectId(user_id)
    container_writes.require_acknowledged_writes(db.containers)
    await _reconcile(owner)
    stored = await _load_owned(owner)
    moves = _batch_moves(stored, batch)
    timestamps = {container.id: container.updated_at for container in stored}
    confirmed: list[ContainerLayoutStep] = []
    try:
        for move in moves:
            previous = timestamps[move.step.id]
            timestamp = _timestamp(previous)
            path = f"layout.{move.step.breakpoint}"
            write = PendingUpdate(
                selector={
                    **_owned_id(owner, move.step.id), "updated_at": previous,
                    **{f"{path}.{key}": value for key, value in move.previous.model_dump().items()},
                },
                changes={path: move.step.rectangle.model_dump(), "updated_at": timestamp},
                layout_step=move.step,
            )
            if not await finish_on_cancel(_write_move(owner, write)):
                if confirmed:
                    raise _interrupted(owner, confirmed)
                raise _conflict("layout_stale", "The dashboard layout changed. Reload before saving.", move.step.breakpoint)
            timestamps[move.step.id] = timestamp
            confirmed.append(move.step)
        return _snapshot(await _load_owned(owner))
    except PyMongoError as error:
        logger.warning("Container layout save interrupted (%s)", type(error).__name__)
        raise _interrupted(owner, confirmed) from None
