import logging
import re
from datetime import datetime, timezone

from bson import ObjectId
from markdown_it import MarkdownIt
from pymongo import DeleteOne, UpdateOne
from pymongo.errors import PyMongoError

from core.api_errors import ApiError
from core.collections import ITEM_COLLECTIONS, visible_item_filter
from core.links import item_links_query, link_origins
from models.types import MimeTypesEnum, TypesEnum


PENDING_IMAGE_LINKS = "image_links_pending"
_IMAGE_URI = re.compile(r"studydesk-file:([a-fA-F0-9]{24})\Z")
_MARKDOWN = MarkdownIt("commonmark", {"html": True}).enable("table")
_logger = logging.getLogger(__name__)


def embedded_file_ids(content: str) -> set[ObjectId]:
    # Parser tokens exclude code, escaped syntax and raw HTML. Reference definitions
    # and inline images produce the same image token, even in a table or nested list.
    ids = set()
    for token in _MARKDOWN.parse(content):
        for child in token.children or ():
            if child.type == "image" and (match := _IMAGE_URI.fullmatch(child.attrGet("src") or "")):
                ids.add(ObjectId(match[1]))
    return ids


async def sync_note_image_links(database, note: dict) -> None:
    """Reconcile derived links while the caller holds the owner's account lock."""
    owner, note_id = note["user_id"], note["_id"]
    selector = {"_id": note_id, "user_id": owner, PENDING_IMAGE_LINKS: note[PENDING_IMAGE_LINKS]}
    notes = database[ITEM_COLLECTIONS[TypesEnum.note]]
    links = database["links"]
    if not (notes.write_concern.acknowledged and links.write_concern.acknowledged):
        raise ApiError(503, "Image links require acknowledged database writes.", code="note_image_sync_interrupted")

    requested = embedded_file_ids(note["content"])
    valid = set()
    if requested:
        rows = await database[ITEM_COLLECTIONS[TypesEnum.file]].find({
            "user_id": owner, "_id": {"$in": list(requested)},
            "mime_type": {"$in": [MimeTypesEnum.png.value, MimeTypesEnum.jpeg.value]},
            **visible_item_filter(TypesEnum.file),
        }, {"_id": 1}).to_list()
        # All unavailable IDs are treated the same so a draft can keep deleted images.
        valid = {row["_id"] for row in rows}

    existing = await links.find(item_links_query(str(owner), TypesEnum.note, [note_id])).to_list()
    operations = []
    for link in existing:
        if link["item_a_type"] == TypesEnum.file.value:
            file_id = link["item_a_id"]
        elif link["item_b_type"] == TypesEnum.file.value:
            file_id = link["item_b_id"]
        else:
            continue
        origins = link_origins(link)
        link_query = {"_id": link["_id"], "user_id": owner}
        if file_id in valid:
            valid.remove(file_id)
            if not origins["automatic"]:
                operations.append(UpdateOne(link_query, {"$set": {"automatic": True}}))
        elif origins["automatic"]:
            if origins["manual"]:
                operations.append(UpdateOne(link_query, {"$unset": {"automatic": ""}}))
            else:
                operations.append(DeleteOne(link_query))

    for file_id in sorted(valid):
        # File sorts before note in the existing unique, direction-normalized pair.
        pair = {"user_id": owner, "item_a_type": "file", "item_a_id": file_id,
                "item_b_type": "note", "item_b_id": note_id}
        operations.append(UpdateOne(pair, {
            "$set": {"automatic": True},
            "$setOnInsert": {"manual": False, "created_at": datetime.now(timezone.utc)},
        }, upsert=True))

    if operations:
        await links.bulk_write(operations)
    # The marker is part of the same write as the Markdown. Only clear it after
    # the separate, replayable bulk operation succeeds for this exact revision.
    await notes.update_one(selector, {"$unset": {PENDING_IMAGE_LINKS: ""}})


async def finish_note_image_sync(database, note: dict) -> None:
    try:
        await sync_note_image_links(database, note)
    except PyMongoError:
        _logger.exception("Image reference sync interrupted for note %s", note["_id"])
        raise ApiError(503, "Note saved. Image reference synchronization will be retried.",
                       code="note_image_sync_interrupted") from None


async def recover_note_image_links(database, owner: ObjectId, note_id: ObjectId | None = None) -> None:
    """Finish interrupted saves while the caller holds the owner's account lock."""
    notes = database[ITEM_COLLECTIONS[TypesEnum.note]]
    query = {"user_id": owner, PENDING_IMAGE_LINKS: {"$exists": True}}
    if note_id is not None:
        query["_id"] = note_id

    async with notes.find(query, {"_id": 1, "user_id": 1, "content": 1, PENDING_IMAGE_LINKS: 1}) as cursor:
        async for note in cursor:
            await finish_note_image_sync(database, note)
