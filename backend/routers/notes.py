from bson import ObjectId
from fastapi import APIRouter, Depends, Query, Response
from core.collections import ITEM_COLLECTIONS
from core.async_work import finish_on_cancel
from core.items import delete_item, delete_items, get_item, prepare_item_create, prepare_item_update
from core.notes import to_note
from core.note_image_links import PENDING_IMAGE_LINKS, embedded_file_ids, finish_note_image_sync
from core.pagination import HAS_MORE_HEADER, NEXT_CURSOR_HEADER
from models.note import NoteCreate, NoteCreated, NoteUpdate, NoteListItem, NotePublic
from models.users import UserPublic
from database import db
from core.security import get_account_writer, get_current_user
from typing import Annotated, Literal
from models.types import PyObjectId, Title, TypesEnum
from pymongo import ReturnDocument
from pymongo.errors import PyMongoError
from core.search import ItemSort, TagMatch, filtered_list
from core.api_errors import ApiError


router = APIRouter(prefix="/notes", tags=["Notes"])
notes_collection = db[ITEM_COLLECTIONS[TypesEnum.note]]




# Create note

@router.post(path='/', status_code=201, response_model=NoteCreated)
async def create_note(note: NoteCreate, user: UserPublic = Depends(get_account_writer)):
    doc = await prepare_item_create(user.id, note.title, note.tags)
    doc["content"] = note.content
    if embedded_file_ids(note.content):
        doc[PENDING_IMAGE_LINKS] = ObjectId()

    async def save():
        result = await notes_collection.insert_one(doc)
        if PENDING_IMAGE_LINKS in doc:
            await finish_note_image_sync(db, {**doc, "_id": result.inserted_id})
        return {"inserted_id": str(result.inserted_id)}

    return await finish_on_cancel(save())


########################################################


# Get one note

@router.get(path='/{note_id}', status_code=200, response_model=NotePublic)
async def get_note(note_id: PyObjectId, user: UserPublic = Depends(get_current_user)):

    result = await get_item(user.id, TypesEnum.note, note_id, not_found_detail="Note not found")
    return to_note(result)


########################################################


# Get all notes filtered by tags + specified 
# ids (usefull when pinning a note or for single view) 

@router.get(
    path="/",
    status_code=200,
    response_model=list[NoteListItem],
    responses={200: {"headers": {
        HAS_MORE_HEADER: {"description": "Whether another page exists", "schema": {"type": "boolean"}},
        NEXT_CURSOR_HEADER: {"description": "Cursor for the next page, when available", "schema": {"type": "string"}},
    }}},
)
async def filtered_list_notes(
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
    result = await filtered_list(
        user_id=user.id,
        collections=["notes"],
        q=q,
        ids=ids,
        tags=tags,
        match=match,
        limit=limit,
        cursor=cursor,
        sort=sort,
        order=order,
    )
    # Keep the list body for existing clients and expose the cursor separately.
    response.headers[HAS_MORE_HEADER] = str(result.has_more).lower()
    if result.next_cursor is not None:
        response.headers[NEXT_CURSOR_HEADER] = result.next_cursor
    return result.items


########################################################


# Update note
@router.patch(path='/{note_id}', status_code=200, response_model=NotePublic)
async def update_note(note_id: PyObjectId, data: NoteUpdate, user: UserPublic = Depends(get_account_writer)):
    changes = await prepare_item_update(user.id, data)
    if "content" in changes:
        # Replace the marker, even when the new content removes the last image.
        changes[PENDING_IMAGE_LINKS] = ObjectId()

    async def save():
        # Match the owner and return the updated Note in the same database operation.
        result = await notes_collection.find_one_and_update(
            {"_id": ObjectId(note_id), "user_id": ObjectId(user.id)},
            {"$set": changes},
            return_document=ReturnDocument.AFTER,
        )
        if result is None:
            raise ApiError(status_code=404, detail="Note not found", code="note_not_found")
        if PENDING_IMAGE_LINKS in result:
            await finish_note_image_sync(db, result)
        return to_note(result)

    return await finish_on_cancel(save())
########################################################


# Delete a note

@router.delete("/{note_id}", status_code=200)
async def delete_note(
    note_id: PyObjectId,
    user: UserPublic = Depends(get_account_writer),
):
    try:
        deleted = await delete_item(user.id, TypesEnum.note, note_id, not_found_detail="Note not found")
    except PyMongoError:
        raise ApiError(503, "Note deletion was interrupted. Try again to finish.", code="note_delete_interrupted") from None
    return {"deleted": deleted}


########################################################


# Delete listed notes

@router.delete("/", status_code=200)
async def delete_listed_notes(
    ids: Annotated[
        list[PyObjectId],
        Query(min_length=1, max_length=100)
    ],
    user: UserPublic = Depends(get_account_writer),
):
    try:
        deleted = await delete_items(user.id, TypesEnum.note, ids)
    except PyMongoError:
        raise ApiError(503, "Note deletion was interrupted. Try again to finish.", code="note_delete_interrupted") from None
    return {"deleted": deleted}
