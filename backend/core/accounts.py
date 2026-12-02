from bson import ObjectId

from core.collections import ITEM_COLLECTIONS
from core.file_deletion import FileDeletionError, FileDeletionService
from core.files import FileUploadService
from database import db
from models.types import TypesEnum


async def delete_account_data(
    user_id: ObjectId, file_deletions: FileDeletionService, file_uploads: FileUploadService,
) -> None:
    # The account lock covers this check and the cleanup. An uncertain insert can outlive its request.
    if file_uploads.has_unconfirmed_reservation(user_id):
        raise FileDeletionError("Account has an unconfirmed file reservation.")
    if not db.write_concern.acknowledged:
        raise FileDeletionError("Account cleanup requires acknowledged writes.")
    await file_deletions.delete_owned_files(user_id)

    collections = (
        "links",
        "containers",
        "form_responses",
        *(name for item_type, name in ITEM_COLLECTIONS.items() if item_type != TypesEnum.file),
        "tags",
        "master_tags",
    )
    for collection in collections:
        await db[collection].delete_many({"user_id": user_id})

    # Standalone MongoDB cannot roll back across collections. Delete the account
    # last so a failed cleanup can be retried with the same session and password.
    removed = await db["users"].delete_one({"_id": user_id})
    if not removed.acknowledged or removed.deleted_count != 1:
        raise FileDeletionError("Could not confirm account removal.")
