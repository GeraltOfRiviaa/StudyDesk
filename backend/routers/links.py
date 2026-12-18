
from datetime import datetime, timezone
from typing import Annotated

from bson import ObjectId
from fastapi import APIRouter, Depends, Query
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from models.link import LinkBase, LinkDeleted, LinkedItem, LinkObjectId, LinkPublic, LinkSearchItem
from models.users import UserPublic
from models.types import TypesEnum
from database import db
from core.security import account_lock, get_account_writer, get_current_user
from core.async_work import finish_on_cancel
from core.items import get_item
from core.indexes import LINK_PAIR_KEYS
from core.links import item_links_query, link_exists, link_origins, link_pair_query, normalize_link, to_link
from core.note_image_links import recover_note_image_links

from core.search_text import substring_filter
from core.collections import ITEM_COLLECTIONS, visible_item_filter
from core.api_errors import ApiError


router = APIRouter(prefix="/links", tags=["Links"])
links_collection = db["links"]




# Search available items for autocomplete
# Can exclude the source item and already linked items


@router.get("/items", status_code=200, response_model=list[LinkSearchItem])
async def search_link_items(
    q: Annotated[str, Query(min_length=1, max_length=150)],
    item_type: TypesEnum | None = None,
    source_type: TypesEnum | None = None,
    source_id: LinkObjectId | None = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 10,
    user: UserPublic = Depends(get_current_user),
):
    uid = ObjectId(user.id)

    # Both source parameters must be provided together
    if (source_type is None) != (source_id is None):
        raise ApiError(
            status_code=422,
            detail="source_type and source_id must be provided together", code="link_source_incomplete",
        )

    excluded = set()

    # Exclude the source item and items already linked to it
    if source_type and source_id:
        await get_item(user.id, source_type, source_id)

        source = (source_type.value, source_id)
        excluded.add(source)

        docs = await links_collection.find(
            {**item_links_query(user.id, source_type, [source_id]), "manual": {"$ne": False}}
        ).to_list(length=None)

        for link in docs:
            a = (link["item_a_type"], str(link["item_a_id"]))
            b = (link["item_b_type"], str(link["item_b_id"]))

            excluded.add(b if a == source else a)

    # Search one specified type or all types
    selected_types = (
        [item_type] if item_type is not None
        else list(TypesEnum)
    )

    results = []
    title_filter = substring_filter(q)

    for selected_type in selected_types:
        collection = db[ITEM_COLLECTIONS[selected_type]]

        # Exclude linked items directly in MongoDB
        excluded_ids = [
            ObjectId(item_id)
            for excluded_type, item_id in excluded
            if excluded_type == selected_type.value
        ]

        query = {
            "user_id": uid,
            "title": title_filter,
            "_id": {"$nin": excluded_ids},
            **visible_item_filter(selected_type),
        }

        # MongoDB filters, sorts and limits the results
        docs = await (
            collection.find(query, {"title": 1})
            .sort("title", 1)
            .limit(limit)
            .to_list(length=limit)
        )

        for doc in docs:
            results.append({
                "id": str(doc["_id"]),
                "type": selected_type.value,
                "title": doc["title"],
            })

    # Sort results from all collections together
    results.sort(key=lambda item: item["title"].casefold())

    return results[:limit]



########################################################


# F1 - get all links connected to an item
# Returns linked item titles for the frontend
# to have working LinksSelector

@router.get("/{item_type}/{item_id}", status_code=200, response_model=list[LinkedItem])
async def get_item_links(
    item_type: TypesEnum,
    item_id: LinkObjectId,
    user: UserPublic = Depends(get_current_user),
):
    # Read a complete link snapshot. File reads may depend on any owned Note.
    async with account_lock(ObjectId(user.id)):
        await get_item(user.id, item_type, item_id)
        if item_type in (TypesEnum.note, TypesEnum.file):
            await finish_on_cancel(recover_note_image_links(
                db, ObjectId(user.id), ObjectId(item_id) if item_type == TypesEnum.note else None,
            ))
        docs = await links_collection.find(item_links_query(user.id, item_type, [item_id])).to_list()

    # ids of linked items
    grouped = {}
    
    linked_items = []

    # Identify the opposite side of each link
    for link in docs:
        if (
            link["item_a_type"] == item_type.value
            and link["item_a_id"] == ObjectId(item_id)
        ):
            linked_type = TypesEnum(link["item_b_type"])
            linked_id = link["item_b_id"]
        else:
            linked_type = TypesEnum(link["item_a_type"])
            linked_id = link["item_a_id"]

        # for every type either add linked items if we already
        # created that type in the dict
        # or create a key of that type and an empty set
        grouped.setdefault(linked_type, set()).add(linked_id)

        # add the item object containing link and item id + item type
        linked_items.append({
            "link_id": str(link["_id"]),
            "item_id": str(linked_id),
            "item_type": linked_type.value,
            **link_origins(link),
        })

    
    titles = {}

    # fetch all linked items grouped by collection
    for linked_type, ids in grouped.items():
        collection = db[ITEM_COLLECTIONS[linked_type]]

        # make one query containing every item from one collection
        items = await collection.find(
            {
                "_id": {"$in": list(ids)},
                "user_id": ObjectId(user.id),
                **visible_item_filter(linked_type),
            },
            {"title": 1},
        ).to_list(length=len(ids))

        # create a title lookup dict
        # ("note", "note2AVDC"): "Mathematics"
        for item in items:
            titles[(linked_type.value, str(item["_id"]))] = item["title"]

    # Combine links with retrieved titles
    results = []

    for item in linked_items:
        key = (item["item_type"], item["item_id"])

        # Skip missing or inaccessible items
        if key not in titles:
            continue

        results.append({
            **item,
            "title": titles[key],
        })

    return results


########################################################


# A1 - create a link between two items

@router.post("/", status_code=201, response_model=LinkPublic)
async def create_link(
    link: LinkBase,
    user: UserPublic = Depends(get_account_writer),
):
    # Check existence and ownership of both items
    await get_item(
        user.id, link.item_a_type, link.item_a_id
    )

    await get_item(
        user.id, link.item_b_type, link.item_b_id
    )

    # Prevent duplicate connections
    pair = normalize_link(link)
    if await link_exists(user.id, pair):
        existing = await links_collection.find_one_and_update(
            {**link_pair_query(user.id, pair), "manual": False, "automatic": True},
            {"$set": {"manual": True}}, return_document=ReturnDocument.AFTER,
        )
        if existing is not None:
            return to_link(existing)
        raise ApiError(
            status_code=409,
            detail="Items are already linked",
            code="link_duplicate",
        )

    now = datetime.now(timezone.utc)

    doc = {
        "user_id": ObjectId(user.id),
        **pair,
        "created_at": now,
        "manual": True,
    }

    try:
        result = await links_collection.insert_one(doc)
    except DuplicateKeyError as error:
        # Only a confirmed pair conflict can be reconciled by the frontend as an existing link.
        pattern = (error.details or {}).get("keyPattern")
        same_pair = pattern == dict(LINK_PAIR_KEYS) or (not pattern and await link_exists(user.id, pair))
        raise ApiError(
            status_code=409,
            detail="Items are already linked" if same_pair else "Link conflicts with an existing record",
            code="link_duplicate" if same_pair else "link_conflict",
        ) from None

    doc["_id"] = result.inserted_id

    return to_link(doc)


########################################################


# D1 - delete a link by its ID

@router.delete("/{link_id}", status_code=200, response_model=LinkDeleted)
async def delete_link(
    link_id: LinkObjectId,
    user: UserPublic = Depends(get_account_writer),
):
    query = {
        "_id": ObjectId(link_id),
        "user_id": ObjectId(user.id),
        "manual": {"$ne": False},
    }
    updated = await links_collection.update_one({**query, "automatic": True}, {"$set": {"manual": False}})
    if updated.modified_count:
        return {"deleted": 1}
    result = await links_collection.delete_one({**query, "automatic": {"$ne": True}})

    if result.deleted_count == 0:
        if await links_collection.find_one({"_id": ObjectId(link_id), "user_id": ObjectId(user.id), "automatic": True}):
            return {"deleted": 0}
        raise ApiError(
            status_code=404,
            detail="Link not found",
            code="link_not_found",
        )

    return {"deleted": result.deleted_count}


########################################################
