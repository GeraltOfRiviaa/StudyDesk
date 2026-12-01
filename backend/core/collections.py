from models.files import FileStatusEnum
from models.types import TypesEnum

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
    # Regex matching is case-sensitive under title collation. Check the BSON type because
    # MongoDB can otherwise match a ready element inside an invalid status array.
    return {"status": {
        "$type": "string", "$not": {"$type": "array"},
        "$regex": rf"\A{FileStatusEnum.ready.value}\z",
    }}
