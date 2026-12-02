from pathlib import Path
from typing import Literal
from uuid import UUID

from bson import Binary, ObjectId
from bson.binary import UuidRepresentation
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from core.collections import ITEM_COLLECTIONS
from core.storage import StorageError, StorageIdentity, read_recovery_state, validate_managed_file_path, write_recovery_state
from models.types import MimeTypesEnum, PyObjectId, TypesEnum


FILES_COLLECTION = ITEM_COLLECTIONS[TypesEnum.file]


async def files_collection_uuid(database) -> UUID:
    result = await database.command("listCollections", filter={"name": FILES_COLLECTION})
    entries = result["cursor"]["firstBatch"]
    if len(entries) == 1 and entries[0]["type"] == "collection":
        value = entries[0].get("info", {}).get("uuid")
        if isinstance(value, UUID):
            return value
        if isinstance(value, Binary) and value.subtype == 4 and len(value) == 16:
            return value.as_uuid(UuidRepresentation.STANDARD)
    raise StorageError("Could not establish the MongoDB files collection identity.")


class ReservationGuard(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    owner_id: PyObjectId
    file_id: PyObjectId
    storage_path: str
    mime_type: MimeTypesEnum
    size: int = Field(strict=True, gt=0)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$", min_length=64, max_length=64)
    confirmed: bool = Field(default=False, strict=True)
    observed_process: PyObjectId | None = None

    @model_validator(mode="after")
    def validate_path(self):
        try:
            validate_managed_file_path(self.storage_path, ObjectId(self.owner_id), ObjectId(self.file_id), self.mime_type)
        except StorageError as error:
            raise ValueError("Invalid managed reservation path.") from error
        return self

    def matches(self, doc: dict) -> bool:
        return (
            doc.get("user_id") == ObjectId(self.owner_id)
            and doc.get("_id") == ObjectId(self.file_id)
            and doc.get("storage_path") == self.storage_path
            and doc.get("mime_type") == self.mime_type.value
            and doc.get("size") == self.size
            and doc.get("sha256") == self.sha256
        )


class RecoveryState(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    version: Literal[1]
    collection_uuid: UUID
    reservation: ReservationGuard | None = None


class RecoveryStateStore:
    def __init__(self, root: Path, identity: StorageIdentity):
        self.root = root
        self.identity = identity
        self._state: RecoveryState | None = None

    @property
    def reservation(self) -> ReservationGuard | None:
        return self._state.reservation if self._state is not None else None

    @property
    def collection_uuid(self) -> UUID | None:
        return self._state.collection_uuid if self._state is not None else None

    async def read(self) -> RecoveryState | None:
        data = await run_in_threadpool(read_recovery_state, self.root, self.identity)
        if data is None:
            return None
        try:
            return RecoveryState.model_validate_json(data)
        except ValidationError:
            raise StorageError("Storage recovery state is invalid. Inspect the paired volume before retrying.") from None

    def load(self, state: RecoveryState) -> None:
        self._state = state

    async def bind(self, collection_uuid: UUID) -> None:
        state = RecoveryState(version=1, collection_uuid=collection_uuid)
        await self._write(state, create=True)

    async def set_reservation(self, reservation: ReservationGuard | None) -> None:
        if self._state is None:
            raise StorageError("Storage recovery pairing has not been established.")
        state = self._state.model_copy(update={"reservation": reservation})
        if reservation is not None and self._state.reservation is None:
            # A failed directory sync can still leave the new guard on disk. Pause in memory too.
            self._state = state
        await self._write(state)

    async def _write(self, state: RecoveryState, *, create: bool = False) -> None:
        await run_in_threadpool(write_recovery_state, self.root, self.identity, state.model_dump_json().encode(), create=create)
        self._state = state
