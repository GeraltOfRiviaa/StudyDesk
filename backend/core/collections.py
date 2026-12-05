from models.files import FileStatusEnum
from models.types import TypesEnum

FORM_ATTEMPTS_COLLECTION = "form_attempts"

ITEM_COLLECTIONS = {
    TypesEnum.note: "notes",
    TypesEnum.file: "files",
    TypesEnum.event: "events",
    TypesEnum.form: "forms",
}

ALLOWED_COLLECTIONS = {
    collection: item_type.value
    for item_type, collection in ITEM_COLLECTIONS.items()
}


def visible_item_filter(item_type: TypesEnum | str | None) -> dict:
    if item_type != TypesEnum.file:
        return {}
    return file_status_filter(FileStatusEnum.ready)


def file_status_filter(*statuses: FileStatusEnum) -> dict:
    # Regex matching is case-sensitive under title collation. Check the BSON type because
    # MongoDB can otherwise match a valid string inside an invalid status array.
    choices = "|".join(status.value for status in statuses)
    return {"status": {
        "$type": "string", "$not": {"$type": "array"},
        "$regex": rf"\A(?:{choices})\z",
    }}
