import asyncio
import logging
from typing import Annotated, Literal

from bson import ObjectId
from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError
from pymongo.errors import PyMongoError
from python_multipart.multipart import parse_options_header
from starlette.datastructures import FormData, UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser
from starlette.requests import ClientDisconnect

from core.collections import ITEM_COLLECTIONS
from core.file_content import FileContentResponse
from core.file_deletion import FileDeletionError, FileDeletionService
from core.files import FileUploadService, finish_on_cancel, to_file, update_file_metadata
from core.items import get_item
from core.pagination import HAS_MORE_HEADER, NEXT_CURSOR_HEADER
from core.search import ItemSort, TagMatch, filtered_item_page
from core.security import get_account_writer, get_current_user
from models.files import FileCreate, FilePublic, FileUpdate
from models.types import PyObjectId, Title, TypesEnum
from models.users import UserPublic
from core.api_errors import ApiError


logger = logging.getLogger(__name__)
router = APIRouter(prefix="/files", tags=["Files"])
_REQUEST_LIMIT = 11 * 1024 * 1024
_METADATA_LIMIT = 16 * 1024


class _UploadParser(MultiPartParser):
    def __init__(self, request: Request, max_file_size: int):
        super().__init__(
            request.headers, self._bounded_body(request), max_files=1, max_fields=1, 
        )
        self.max_file_size = max_file_size
        # Keep the bounded spool in memory during receive. It rolls to disk in the worker
        # when validation needs a descriptor, so parser cancellation can close it immediately.
        self.spool_max_size = min(max_file_size, _REQUEST_LIMIT)
        self.part_bytes = 0
        self.complete = False

    def on_part_begin(self) -> None:
        super().on_part_begin()
        self.part_bytes = 0

    def on_headers_finished(self) -> None:
        super().on_headers_finished()
        part = self._current_part
        expected = "file" if part.file is not None else "metadata"
        if part.field_name != expected:
            raise MultiPartException("Expected one binary file and one text metadata field.")

    def on_part_data(self, data: bytes, start: int, end: int) -> None:
        self.part_bytes += end - start
        limit = self.max_file_size if self._current_part.file is not None else _METADATA_LIMIT
        if self.part_bytes > limit:
            raise ApiError(413, "Upload file or metadata exceeds its size limit.", code="upload_part_limit")
        super().on_part_data(data, start, end)

    def on_end(self) -> None:
        self.complete = True

    async def _bounded_body(self, request: Request):
        received = 0
        async for chunk in request.stream():
            received += len(chunk)
            if received > _REQUEST_LIMIT:
                raise ApiError(413, "Upload request exceeds 11 MiB.", code="upload_request_limit", params={"limit": 11})
            yield chunk

        # Raise inside Starlette's parser so it closes even a spool for an unfinished part.
        if not self.complete:
            raise MultiPartException("Multipart upload ended before the closing boundary.")


async def _read_form(request: Request, service: FileUploadService) -> FormData:
    media_type, _ = parse_options_header(request.headers.get("content-type"))
    if media_type != b"multipart/form-data":
        raise ApiError(415, "Expected multipart/form-data.", code="upload_multipart_required")
    try:
        async with asyncio.timeout(service.settings.upload_read_timeout):
            return await _UploadParser(request, service.settings.max_size).parse()
    except TimeoutError:
        raise ApiError(408, "Upload timed out while receiving the request.", code="upload_timeout") from None
    except (MultiPartException, ClientDisconnect):
        raise ApiError(422, "Invalid or incomplete multipart upload.", code="upload_multipart_invalid") from None
    except OSError:
        logger.exception("Could not spool the incoming upload")
        raise ApiError(503, "Upload storage is temporarily unavailable.", code="upload_storage_unavailable") from None


@router.post("/", status_code=201, response_model=FilePublic, openapi_extra={
    "requestBody": {"required": True, "content": {"multipart/form-data": {"schema": {
        "type": "object",
        "required": ["file", "metadata"],
        "properties": {
            "file": {"type": "string", "format": "binary"},
            "metadata": {"type": "string", "description": 'JSON text with title and optional tags, e.g. {"title":"Slides"}.'},
        },
    }}}},
})
async def upload_file(request: Request, user: UserPublic = Depends(get_current_user)) -> FilePublic:
    # A declarative Form or File parameter would let FastAPI parse before authenticating.
    service: FileUploadService = request.app.state.file_uploads
    async with service.upload_slot():
        form = await _read_form(request, service)
        try:
            incoming = form.get("file")
            raw_metadata = form.get("metadata")
            if not isinstance(incoming, UploadFile) or not isinstance(raw_metadata, str):
                raise ApiError(422, "Expected one binary file and one text metadata field.", code="upload_parts_invalid")
            try:
                metadata = FileCreate.model_validate_json(raw_metadata)
            except ValidationError as error:
                issues = error.errors(include_input=False, include_url=False)
                for issue in issues:
                    issue["loc"] = ("body", "metadata", *issue["loc"])
                raise RequestValidationError(issues) from None
            return await service.upload(user, metadata, incoming)
        finally:
            await finish_on_cancel(form.close())


@router.get("/", response_model=list[FilePublic], responses={200: {"headers": {
    HAS_MORE_HEADER: {"description": "Whether another page exists", "schema": {"type": "boolean"}},
    NEXT_CURSOR_HEADER: {"description": "Cursor for the next page, when available", "schema": {"type": "string"}},
}}})
async def list_files(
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
) -> list[FilePublic]:
    docs, next_cursor = await filtered_item_page(
        user.id, [ITEM_COLLECTIONS[TypesEnum.file]], q, ids, tags, match, limit, cursor, sort, order,
        extra_fields=("filename", "mime_type", "size"),
    )
    response.headers[HAS_MORE_HEADER] = str(next_cursor is not None).lower()
    if next_cursor is not None:
        response.headers[NEXT_CURSOR_HEADER] = next_cursor
    return [to_file(doc) for doc in docs]


@router.get("/{file_id}", response_model=FilePublic)
async def get_file(file_id: PyObjectId, user: UserPublic = Depends(get_current_user)) -> FilePublic:
    return to_file(await get_item(user.id, TypesEnum.file, file_id, not_found_detail="File not found"))


@router.patch("/{file_id}", response_model=FilePublic)
async def update_file(
    file_id: PyObjectId, data: FileUpdate, user: UserPublic = Depends(get_account_writer),
) -> FilePublic:
    return await update_file_metadata(user.id, file_id, data)


@router.delete("/{file_id}")
async def delete_file(
    file_id: PyObjectId, request: Request, user: UserPublic = Depends(get_account_writer),
):
    service: FileDeletionService = request.app.state.file_deletions
    owner = ObjectId(user.id)
    try:
        targets = await service.preflight(owner, [ObjectId(file_id)])
        if not targets:
            raise ApiError(404, "File not found", code="file_not_found")
        await service.delete_file(owner, targets[0])
    except (PyMongoError, FileDeletionError):
        logger.exception("File deletion interrupted for file %s", file_id)
        raise ApiError(503, "File deletion was interrupted. Try again to finish.", code="file_delete_interrupted") from None
    return {"deleted": 1}


@router.get("/{file_id}/preview", response_class=Response)
async def preview_file(
    file_id: PyObjectId, request: Request, user: UserPublic = Depends(get_current_user),
) -> Response:
    return FileContentResponse(
        request.app.state.file_settings.root, request.app.state.file_storage_identity,
        user, file_id, request.headers, inline=True,
    )


@router.get("/{file_id}/download", response_class=Response)
async def download_file(
    file_id: PyObjectId, request: Request, user: UserPublic = Depends(get_current_user),
) -> Response:
    return FileContentResponse(
        request.app.state.file_settings.root, request.app.state.file_storage_identity,
        user, file_id, request.headers, inline=False,
    )
