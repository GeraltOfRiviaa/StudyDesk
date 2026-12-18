import logging
from datetime import datetime, timezone

from bson import ObjectId
from fastapi import HTTPException
from pymongo.errors import PyMongoError

from core.collections import ITEM_COLLECTIONS, visible_item_filter
from core.container_writes import settle_pending_write
from core.file_deletion import FileDeletionError, FileDeletionService
from core.items import delete_items, owned_items_query, prepare_item_deletion
from core.links import item_links_query
from core.tags import validate_tag_ids
from database import db
from models.bulk import BulkDeleteResult, BulkItem, BulkUnlinkResult, BulkUpdateResult
from models.types import MAX_TAGS_PER_ITEM, PyObjectId, TypesEnum
from core.api_errors import ApiError


logger = logging.getLogger(__name__)


def group_items(items: list[BulkItem]) -> dict[TypesEnum, set[ObjectId]]:
    grouped: dict[TypesEnum, set[ObjectId]] = {}
    for item in items:
        grouped.setdefault(item.type, set()).add(ObjectId(item.id))
    return grouped


async def validate_items(user_id: str, grouped: dict[TypesEnum, set[ObjectId]]) -> None:
    for item_type, ids in grouped.items():
        collection = db[ITEM_COLLECTIONS[item_type]]
        count = await collection.count_documents({
            **owned_items_query(user_id, ids), **visible_item_filter(item_type),
        })
        if count != len(ids):
            raise ApiError(status_code=404, detail="One or more items not found", code="items_not_found")


def _completed_targets(item_type: TypesEnum, ids: set[ObjectId]) -> list[dict[str, str]]:
    return [{"type": item_type.value, "id": str(item_id)} for item_id in sorted(ids)]


def _bulk_failure(
    operation: str, user_id: str, completed: list[dict[str, str]], writing: bool, **counts: int
) -> HTTPException:
    logger.exception("Bulk %s interrupted for user %s", operation, user_id)
    if writing:
        message = f"Bulk {operation} was interrupted. The failed write may have applied. Retry the unfinished targets."
    elif operation == "deletion":
        message = "Could not start bulk deletion. No items were deleted."
    else:
        message = f"Could not validate bulk {operation}. No changes were made."
    return ApiError(status_code=503, detail={"message": message, "completed_items": completed, **counts}, code="bulk_operation_interrupted" if writing else "bulk_operation_rejected")


async def bulk_delete(
    user_id: PyObjectId, items: list[BulkItem], *, file_deletions: FileDeletionService,
) -> BulkDeleteResult:
    grouped = group_items(items)
    owner = ObjectId(user_id)
    deleted = 0
    completed = []
    writing = False
    try:
        # Check all groups before writing so a dependency conflict leaves the batch intact.
        owned_groups = {}
        prepared_files = []
        for item_type, ids in grouped.items():
            if item_type == TypesEnum.file:
                prepared_files = await file_deletions.preflight(owner, ids)
            else:
                owned_groups[item_type] = await prepare_item_deletion(user_id, item_type, ids)

        if prepared_files or any(owned_groups.values()):
            await settle_pending_write(db, owner)
        writing = True
        for item_type, ids in grouped.items():
            if item_type == TypesEnum.file:
                # Only confirmed File removals count as completed, even when a later File fails.
                for target in prepared_files:
                    await file_deletions.delete_file(owner, target)
                    deleted += 1
                    completed.append({"type": item_type.value, "id": str(target["_id"])})
                continue
            deleted += await delete_items(user_id, item_type, owned_groups[item_type], preflighted=True)
            # Already unavailable IDs are resolved too, but only acknowledged deletions count as changes.
            completed.extend(_completed_targets(item_type, ids))
    except (PyMongoError, FileDeletionError):
        raise _bulk_failure("deletion", user_id, completed, writing, deleted=deleted) from None

    # An unavailable ID looks the same whether it is missing or belongs to another user.
    requested = sum(len(ids) for ids in grouped.values())
    return BulkDeleteResult(deleted=deleted, skipped=requested - deleted)


async def _check_tag_capacity(
    user_id: str, grouped: dict[TypesEnum, set[ObjectId]], tag_ids: list[ObjectId]
) -> None:
    for item_type, ids in grouped.items():
        collection = db[ITEM_COLLECTIONS[item_type]]
        query = {**owned_items_query(user_id, ids), **visible_item_filter(item_type)}
        if await collection.count_documents({**query, "$expr": {"$not": [{"$isArray": "$tags"}]}}):
            raise ApiError(status_code=409, detail="An item has an invalid tag array", code="tag_array_invalid")

        # $addToSet leaves existing duplicates in place, so count the actual array entries.
        resulting_size = {
            "$add": [{"$size": "$tags"}, {"$size": {"$setDifference": [tag_ids, "$tags"]}}],
        }
        if await collection.count_documents({**query, "$expr": {"$gt": [resulting_size, MAX_TAGS_PER_ITEM]}}):
            raise ApiError(status_code=400, detail="An item would exceed the tag limit", code="item_tag_limit")


async def bulk_add_tags(user_id: PyObjectId, items: list[BulkItem], tags: list[PyObjectId]) -> BulkUpdateResult:
    return await _change_tags(user_id, items, tags)


async def bulk_remove_tags(user_id: PyObjectId, items: list[BulkItem]) -> BulkUpdateResult:
    return await _change_tags(user_id, items, None)


async def _change_tags(
    user_id: PyObjectId, items: list[BulkItem], tags: list[PyObjectId] | None
) -> BulkUpdateResult:
    grouped = group_items(items)
    completed = []
    matched = 0
    modified = 0
    writing = False
    operation = "tag clearing" if tags is None else "tag assignment"

    try:
        # The router holds the account lock across ownership, capacity checks and every write.
        await validate_items(user_id, grouped)
        now = datetime.now(timezone.utc)
        if tags is None:
            condition = {"$ne": []}
            changes = {"$set": {"tags": [], "updated_at": now}}
        else:
            tag_ids = await validate_tag_ids(user_id, tags)
            await _check_tag_capacity(user_id, grouped, tag_ids)
            condition = {"$not": {"$all": tag_ids}}
            changes = {"$addToSet": {"tags": {"$each": tag_ids}}, "$set": {"updated_at": now}}

        writing = True
        for item_type, ids in grouped.items():
            # Skip no-op writes so retries do not advance timestamps or inflate modified counts.
            query = {**owned_items_query(user_id, ids), **visible_item_filter(item_type), "tags": condition}
            result = await db[ITEM_COLLECTIONS[item_type]].update_many(query, changes)
            modified += result.modified_count
            matched += len(ids)
            completed.extend(_completed_targets(item_type, ids))
    except PyMongoError:
        raise _bulk_failure(operation, user_id, completed, writing, matched=matched, modified=modified) from None

    return BulkUpdateResult(matched=matched, modified=modified)


async def bulk_remove_links(user_id: PyObjectId, items: list[BulkItem]) -> BulkUnlinkResult:
    grouped = group_items(items)
    writing = False
    removed = 0
    try:
        await validate_items(user_id, grouped)
        conditions = [
            condition
            for item_type, ids in grouped.items()
            for condition in item_links_query(user_id, item_type, ids)["$or"]
        ]
        writing = True
        query = {"user_id": ObjectId(user_id), "$or": conditions, "manual": {"$ne": False}}
        deleted = await db["links"].delete_many({**query, "automatic": {"$ne": True}})
        removed = deleted.deleted_count
        updated = await db["links"].update_many({**query, "automatic": True}, {"$set": {"manual": False}})
        return BulkUnlinkResult(deleted=removed + updated.modified_count)
    except PyMongoError:
        # A confirmed first command contributes to the count, but all targets can be retried.
        raise _bulk_failure("link removal", user_id, [], writing, deleted=removed) from None
