from collections.abc import Collection
from datetime import datetime, timezone

from bson import ObjectId
from pydantic import BaseModel
from pymongo.asynchronous.collection import AsyncCollection

from core.async_work import finish_on_cancel
from core.collections import FORM_ATTEMPTS_COLLECTION, ITEM_COLLECTIONS, visible_item_filter
from core.container_writes import clear_item_references, settle_pending_write
from core.links import delete_item_links
from core.note_image_links import PENDING_IMAGE_LINKS
from core.tags import validate_tag_ids
from database import db
from models.types import PyObjectId, TagIdInput, Title, TypesEnum
from core.api_errors import ApiError


def owned_items_query(user_id: PyObjectId, ids: Collection[ObjectId]) -> dict:
    return {"user_id": ObjectId(user_id), "_id": {"$in": list(ids)}}


async def get_item(
    user_id: PyObjectId,
    item_type: TypesEnum,
    item_id: PyObjectId,
    *,
    not_found_detail: str = "Item not found",
    projection: dict[str, int] | None = None,
) -> dict:
    doc = await db[ITEM_COLLECTIONS[item_type]].find_one({
        "_id": ObjectId(item_id),
        "user_id": ObjectId(user_id),
        **visible_item_filter(item_type),
    }, projection)
    if doc is None:
        raise ApiError(status_code=404, detail=not_found_detail, code=f"{item_type.value}_not_found")
    return doc


async def prepare_item_create(user_id: PyObjectId, title: Title, tags: TagIdInput) -> dict:
    tag_ids = await validate_tag_ids(user_id, tags)
    now = datetime.now(timezone.utc)
    return {
        "user_id": ObjectId(user_id),
        "title": title,
        "tags": tag_ids,
        "created_at": now,
        "updated_at": now,
    }


async def prepare_item_update(user_id: PyObjectId, data: BaseModel) -> dict:
    changes = data.model_dump(
        exclude_unset=True,
        exclude={"_id", "id", "user_id", "created_at", "updated_at"},
    )
    if not changes:
        raise ApiError(status_code=400, detail="Nothing to update", code="nothing_to_update")

    # Omitted tags leave the stored array intact. An empty array clears it.
    if "tags" in changes:
        if changes["tags"] is None:
            raise ApiError(status_code=400, detail="Invalid tag ids", code="tag_ids_invalid")
        changes["tags"] = await validate_tag_ids(user_id, changes["tags"])

    changes["updated_at"] = datetime.now(timezone.utc)
    return changes


async def ensure_form_response_owners(
    responses: AsyncCollection, user_id: ObjectId, form_ids: Collection[ObjectId],
) -> None:
    # Check by owned form IDs first. A missing or different owner would survive owner-scoped cleanup.
    response = await responses.find_one(
        {"form_id": {"$in": list(form_ids)}, "user_id": {"$ne": user_id}}, {"_id": 1},
    )
    if response is not None:
        raise ApiError(status_code=409, detail="A form response has an inconsistent owner.", code="item_consistency_error")


async def prepare_item_deletion(
    user_id: PyObjectId, item_type: TypesEnum, item_ids: Collection[ObjectId]
) -> set[ObjectId]:
    if item_type == TypesEnum.file:
        raise ApiError(status_code=409, detail="File deletion requires managed cleanup.", code="file_managed_cleanup_required")

    docs = await db[ITEM_COLLECTIONS[item_type]].find(
        owned_items_query(user_id, item_ids), {"_id": 1}
    ).to_list()
    owned_ids = {doc["_id"] for doc in docs}

    if item_type == TypesEnum.form and owned_ids:
        await ensure_form_response_owners(db["form_responses"], ObjectId(user_id), owned_ids)

    return owned_ids


async def delete_items(
    user_id: PyObjectId,
    item_type: TypesEnum,
    item_ids: Collection[PyObjectId | ObjectId],
    *,
    preflighted: bool = False,
) -> int:
    ids = {ObjectId(item_id) for item_id in item_ids}
    # Keep the managed File guard even when a caller claims to have already preflighted its IDs.
    if item_type == TypesEnum.file or (ids and not preflighted):
        ids = await prepare_item_deletion(user_id, item_type, ids)
    if not ids:
        return 0

    return await finish_on_cancel(_delete_preflighted_items(user_id, item_type, ids))


async def _delete_preflighted_items(user_id: PyObjectId, item_type: TypesEnum, ids: set[ObjectId]) -> int:
    owner = ObjectId(user_id)
    await settle_pending_write(db, owner)
    if item_type == TypesEnum.note:
        # If cleanup removes links but fails to remove the Note, its next read can restore image links.
        await db[ITEM_COLLECTIONS[item_type]].update_many(owned_items_query(user_id, ids), {
            "$set": {PENDING_IMAGE_LINKS: ObjectId()},
        })
    # Clear dependencies first so a cleanup failure leaves the item available for a retry.
    await delete_item_links(user_id, item_type, ids)
    if item_type == TypesEnum.form:
        form_dependencies = {"user_id": owner, "form_id": {"$in": list(ids)}}
        await db["form_responses"].delete_many(form_dependencies)
        await db[FORM_ATTEMPTS_COLLECTION].delete_many(form_dependencies)
    await clear_item_references(db["containers"], owner, item_type, ids)
    result = await db[ITEM_COLLECTIONS[item_type]].delete_many(owned_items_query(user_id, ids))
    return result.deleted_count


async def delete_item(
    user_id: PyObjectId,
    item_type: TypesEnum,
    item_id: PyObjectId,
    *,
    not_found_detail: str = "Item not found",
) -> int:
    deleted = await delete_items(user_id, item_type, [item_id])
    if not deleted:
        raise ApiError(status_code=404, detail=not_found_detail, code=f"{item_type.value}_not_found")
    return deleted
