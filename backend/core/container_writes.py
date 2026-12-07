from collections.abc import Collection
from dataclasses import dataclass

from bson import ObjectId
from pymongo.errors import ConnectionFailure, DuplicateKeyError, InvalidOperation, PyMongoError, WriteConcernError

from core.async_work import finish_on_cancel
from models.container import ContainerDB, ContainerLayoutStep, ContainerView
from models.types import TypesEnum


@dataclass(frozen=True)
class PendingCreate:
    container: ContainerDB


@dataclass(frozen=True)
class PendingUpdate:
    selector: dict
    changes: dict
    layout_step: ContainerLayoutStep | None = None


# The account lock serializes access. Following writes settle the previous command first.
pending_writes: dict[ObjectId, PendingCreate | PendingUpdate] = {}


def outcome_uncertain(error: PyMongoError) -> bool:
    return isinstance(error, (ConnectionFailure, WriteConcernError)) or error.timeout


def require_acknowledged_writes(collection) -> None:
    if not collection.write_concern.acknowledged:
        raise InvalidOperation("Container writes require acknowledged database writes.")


async def settle_pending_write(database, owner: ObjectId) -> None:
    """Resolve the owner's in-flight container write while the caller holds the account lock."""
    pending = pending_writes.get(owner)
    if pending is None:
        return
    collection = database["containers"]
    require_acknowledged_writes(collection)
    await finish_on_cancel(_settle(collection, owner, pending))


async def _settle(collection, owner: ObjectId, pending: PendingCreate | PendingUpdate) -> None:
    if isinstance(pending, PendingCreate):
        # Reference deletions settle pending writes first, so the original validated insert can be replayed.
        selector = {"_id": ObjectId(pending.container.id), "user_id": owner}
        if await collection.find_one(selector, {"_id": 1}) is None:
            try:
                await collection.insert_one(pending.container.to_mongo())
            except DuplicateKeyError:
                if await collection.find_one(selector, {"_id": 1}) is None:
                    raise
    else:
        # Once the old timestamp stops matching, a late copy of the original update cannot apply.
        await collection.update_one(pending.selector, {"$set": pending.changes})
    del pending_writes[owner]


def _next_timestamp() -> dict:
    # BSON timestamps use milliseconds. A cleanup must advance an earlier write's guard.
    return {"$max": ["$$NOW", {"$add": ["$updated_at", 1]}]}


async def clear_item_references(
    collection, owner: ObjectId, item_type: TypesEnum, ids: Collection[ObjectId],
) -> None:
    require_acknowledged_writes(collection)
    await collection.update_many(
        {"user_id": owner, "view": ContainerView.single.value, "type": item_type.value, "item_id": {"$in": list(ids)}},
        [{"$set": {"item_id": None, "updated_at": _next_timestamp()}}],
    )


async def remove_filter_tags(collection, owner: ObjectId, tag_ids: list[ObjectId]) -> None:
    require_acknowledged_writes(collection)
    # The second stage sees the filtered array. Both stages apply together on each document.
    await collection.update_many(
        {"user_id": owner, "filter_tags": {"$in": tag_ids}},
        [
            {"$set": {"filter_tags": {"$filter": {
                "input": "$filter_tags", "as": "tag", "cond": {"$not": [{"$in": ["$$tag", tag_ids]}]},
            }}}},
            {"$set": {
                "filter_match": {"$cond": [{"$eq": [{"$size": "$filter_tags"}, 0]}, None, "$filter_match"]},
                "updated_at": _next_timestamp(),
            }},
        ],
    )
