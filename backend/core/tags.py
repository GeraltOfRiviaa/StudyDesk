import logging
from collections.abc import Sequence
from datetime import datetime, timezone
from typing import Any, Literal

from bson import ObjectId
from pymongo.errors import PyMongoError

from models.tag import PaginatedTags, TagPublic
from database import db
from core.async_work import finish_on_cancel
from core.search_text import substring_filter
from core.collections import ALLOWED_COLLECTIONS, ITEM_COLLECTIONS, visible_item_filter
from core.container_writes import remove_filter_tags, settle_pending_write
from core.indexes import SIMPLE_COLLATION, TAG_NAME_COLLATION
from core.pagination import CursorBoundary, cursor_fingerprint, decode_cursor, encode_cursor
from core.api_errors import ApiError


tags_collection = db["tags"]
logger = logging.getLogger(__name__)
TagSort = Literal["name", "created_at", "updated_at"]

def to_tag(doc: dict) -> TagPublic:
    return TagPublic(
        id=str(doc["_id"]),
        name=doc["name"],
        color=doc["color"],
        created_at=doc["created_at"],
        updated_at=doc["updated_at"],
    )


def build_tag_list_query(user_id: str, q: str | None) -> dict[str, Any]:
    query: dict[str, Any] = {"user_id": ObjectId(user_id)}
    if q:
        query["name"] = substring_filter(q)
    return query


def tag_cursor_filter(boundary: CursorBoundary, sort: TagSort, direction: int) -> dict[str, Any]:
    operator = "$gt" if direction == 1 else "$lt"
    return {"$or": [
        {sort: {operator: boundary.value}},
        {sort: boundary.value, "_id": {operator: boundary.item_id}},
    ]}


async def list_library_tags(
    user_id: str,
    q: str | None,
    sort: TagSort,
    order: Literal["asc", "desc"],
    limit: int,
    cursor: str | None,
) -> PaginatedTags:
    q = q.strip() if q else ""
    query = build_tag_list_query(user_id, q)
    fingerprint = cursor_fingerprint(
        mode="tags", owner=str(query["user_id"]), search=q, sort=sort, order=order,
    )
    direction = 1 if order == "asc" else -1
    if cursor is not None:
        boundary = decode_cursor(cursor, fingerprint, text_limit=50 if sort == "name" else None)
        query.update(tag_cursor_filter(boundary, sort, direction))

    # Use the same collation for the sort and its cursor comparisons.
    docs = await (
        tags_collection.find(query)
        .collation(TAG_NAME_COLLATION if sort == "name" else SIMPLE_COLLATION)
        .sort([(sort, direction), ("_id", direction)])
        .limit(limit + 1)
        .to_list(length=limit + 1)
    )
    has_more = len(docs) > limit
    docs = docs[:limit]
    next_cursor = None
    if has_more:
        last = docs[-1]
        next_cursor = encode_cursor(CursorBoundary(last[sort], last["_id"]), fingerprint)

    return PaginatedTags(
        items=[to_tag(doc) for doc in docs],
        next_cursor=next_cursor,
        has_more=has_more,
    )


# Collections containing tag references
TAG_REFS = [
    (collection, "tags")
    for collection in ITEM_COLLECTIONS.values()
] + [
    ("containers", "filter_tags")
]


def normalize_tag_ids(tag_ids: Sequence[str]) -> list[ObjectId]:
    # Convert before deduplication so hex casing cannot change which IDs are checked or written.
    return list(dict.fromkeys(ObjectId(tag_id) for tag_id in tag_ids))


async def validate_tag_ids(
    user_id: str,
    tag_ids: Sequence[str],
) -> list[ObjectId]:
    ids = normalize_tag_ids(tag_ids)

    if not ids:
        return []

    count = await tags_collection.count_documents({
        "_id": {"$in": ids},
        "user_id": ObjectId(user_id)
    })

    if count != len(ids):
        raise ApiError(
            status_code=400,
            detail="Invalid tag ids",
            code="tag_ids_invalid",
        )

    return ids


# Count tag usage across collections
async def count_usage(
    uid: ObjectId,
    tids: list[ObjectId]
) -> dict[str, int]:

    result = {}

    for collection, field in TAG_REFS:
        count = await db[collection].count_documents({
            "user_id": uid,
            field: {"$in": tids},
            **visible_item_filter(ALLOWED_COLLECTIONS.get(collection)),
        })

        result[collection] = count

    return result


async def delete_tags(user_id: str, tag_ids: Sequence[str], *, confirm: bool) -> int:
    return await finish_on_cancel(_delete_tags(user_id, tag_ids, confirm=confirm))


async def _delete_tags(user_id: str, tag_ids: Sequence[str], *, confirm: bool) -> int:
    uid = ObjectId(user_id)
    ids = normalize_tag_ids(tag_ids)
    owned_tags = {"_id": {"$in": ids}, "user_id": uid}
    stage = "inspection"

    try:
        # A retry can see different ownership or usage after the previous attempt released its lock.
        if await tags_collection.count_documents(owned_tags) != len(ids):
            raise ApiError(status_code=404, detail="Tag not found", code="tag_not_found")
        # A recovered settings patch can change usage, so settle it before asking for confirmation.
        stage = "pending_write"
        await settle_pending_write(db, uid)
        stage = "inspection"
        by_collection = await count_usage(uid, ids)
        total = sum(by_collection.values())
        if total and not confirm:
            raise ApiError(
                status_code=409,
                detail={"message": "Tags in use", "total": total, "by_collection": by_collection},
                code="tags_in_use",
            )

        stage = "cleanup"
        now = datetime.now(timezone.utc)
        # Clean references at every lifecycle status, including items hidden from usage counts.
        for collection in ITEM_COLLECTIONS.values():
            await db[collection].update_many(
                {"user_id": uid, "tags": {"$in": ids}},
                {"$pull": {"tags": {"$in": ids}}, "$set": {"updated_at": now}},
            )
        await remove_filter_tags(db["containers"], uid, ids)

        stage = "deletion"
        result = await tags_collection.delete_many(owned_tags)
        return result.deleted_count
    except PyMongoError:
        logger.exception("Tag deletion interrupted during %s for user %s", stage, uid)
        message = {
            "inspection": "Could not check tag ownership or usage. Try again.",
            "pending_write": "Could not confirm an earlier container write. Tag deletion has not started.",
            "cleanup": "Tag cleanup was interrupted. Some references may have been removed. Try again to finish.",
            "deletion": "Could not confirm tag deletion. Refresh and retry any remaining tags.",
        }[stage]
        raise ApiError(status_code=503, detail={"message": message}, code="tag_operation_unconfirmed") from None
