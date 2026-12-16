import logging
import re
from pathlib import Path
from typing import BinaryIO
from urllib.parse import quote

from anyio import CancelScope
from fastapi import HTTPException
from fastapi.concurrency import run_in_threadpool
from pymongo.errors import PyMongoError
from starlette.datastructures import Headers
from starlette.responses import Response, StreamingResponse
from starlette.types import Receive, Scope, Send

from core.files import finish_on_cancel
from core.items import get_item
from core.security import account_writer
from core.storage import ContentIntegrityError, StorageError, StorageIdentity, open_managed_file, verify_file_content
from models.types import MimeTypesEnum, PyObjectId, TypesEnum
from models.users import UserPublic
from core.api_errors import ApiError


logger = logging.getLogger(__name__)
_PRIVATE_HEADERS = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}
_PDF_PREVIEW_HEADERS = {"Content-Security-Policy": "frame-ancestors 'none'", "X-Frame-Options": "DENY"}
_BYTE_RANGE = re.compile(r"bytes=([0-9]*)-([0-9]*)", re.IGNORECASE)
_STREAM_CHUNK_SIZE = 64 * 1024


def _content_error(status: int, code: str, message: str) -> HTTPException:
    return ApiError(status, {"code": code, "message": message}, headers=_PRIVATE_HEADERS, code=code)


def _select_range(headers: Headers, size: int) -> tuple[int, int] | None:
    values = headers.getlist("range")
    # There is no public entity validator. If-Range therefore falls back to the full response.
    if len(values) != 1 or "if-range" in headers or len(values[0]) > 128:
        return None
    match = _BYTE_RANGE.fullmatch(values[0].strip())
    if not match or not any(match.groups()):
        return None
    first, last = match.groups()
    if first:
        start = int(first)
        end = int(last) if last else size - 1
        if last and end < start:
            return None
    else:
        start = max(0, size - int(last))
        end = size - 1
    if start >= size:
        raise ApiError(416, "Byte range is not satisfiable.", headers={
            **_PRIVATE_HEADERS, "Accept-Ranges": "bytes", "Content-Range": f"bytes */{size}",
        }, code="file_range_invalid")
    return start, min(end, size - 1)


def _disposition(filename: str, *, inline: bool) -> str:
    kind = "inline" if inline else "attachment"
    encoded = quote(filename, safe="")
    if encoded == filename:
        return f'{kind}; filename="{filename}"'
    return f"{kind}; filename*=UTF-8''{encoded}"


async def _stream_chunks(source: BinaryIO, remaining: int, file_id: PyObjectId):
    try:
        while remaining:
            chunk = await finish_on_cancel(run_in_threadpool(source.read, min(remaining, _STREAM_CHUNK_SIZE)))
            if not chunk:
                raise OSError("Verified file ended during streaming.")
            remaining -= len(chunk)
            yield chunk
    except OSError:
        # The response headers have been sent. Abort the transfer and record the failure.
        logger.exception("File %s could not finish streaming", file_id)
        raise


class FileContentResponse(Response):
    def __init__(
        self, root: Path, identity: StorageIdentity, user: UserPublic, file_id: PyObjectId, headers: Headers, *, inline: bool,
    ):
        super().__init__()
        self._root = root
        self._storage_identity = identity
        self._user = user
        self._file_id = file_id
        self._request_headers = headers
        self._inline = inline

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        source = None

        async def open_content(doc: dict, mime_type: MimeTypesEnum) -> None:
            nonlocal source
            # Assign inside the joined task so cancellation cannot discard an opened handle.
            source = await run_in_threadpool(
                open_managed_file, self._root, self._storage_identity, doc.get("storage_path"), doc["user_id"],
                doc["_id"], mime_type,
            )

        try:
            try:
                async with account_writer(self._user):
                    doc = await get_item(self._user.id, TypesEnum.file, self._file_id, not_found_detail="File not found")
                    try:
                        mime_type = MimeTypesEnum(doc.get("mime_type"))
                    except ValueError:
                        raise ContentIntegrityError("Stored content type is invalid.") from None
                    filename = doc.get("filename")
                    if not isinstance(filename, str) or not filename:
                        raise ContentIntegrityError("Stored filename is invalid.")
                    await finish_on_cancel(open_content(doc, mime_type))

                # The descriptor keeps the opened file alive after Linux unlink. Hashing and
                # streaming can proceed with the account lock released.
                size = doc.get("size")
                await finish_on_cancel(run_in_threadpool(verify_file_content, source, size, doc.get("sha256")))
                selected = _select_range(self._request_headers, size)
                start, end = selected if selected is not None else (0, size - 1)
                await finish_on_cancel(run_in_threadpool(source.seek, start))
            except ContentIntegrityError as error:
                logger.warning("File %s failed content verification: %s", self._file_id, error)
                raise _content_error(409, "file_content_unavailable", "File content is unavailable.") from None
            except (OSError, StorageError, PyMongoError):
                logger.exception("File %s could not be opened or verified", self._file_id)
                raise _content_error(503, "file_storage_unavailable", "File storage is temporarily unavailable.") from None

            length = end - start + 1
            headers = {
                **_PRIVATE_HEADERS, "Accept-Ranges": "bytes", "Content-Length": str(length),
                "Content-Disposition": _disposition(filename, inline=self._inline),
            }
            if self._inline and mime_type == MimeTypesEnum.pdf:
                # Require top-level navigation. PDF execution isolation comes from the native viewer.
                headers.update(_PDF_PREVIEW_HEADERS)
            if selected is not None:
                headers["Content-Range"] = f"bytes {start}-{end}/{size}"
            stream = StreamingResponse(
                _stream_chunks(source, length, self._file_id), status_code=206 if selected is not None else 200,
                headers=headers, media_type=mime_type.value, background=self.background,
            )
            await stream(scope, receive, send)
        finally:
            if source is not None:
                # This also runs when the client disconnects before the first body chunk.
                with CancelScope(shield=True):
                    try:
                        await finish_on_cancel(run_in_threadpool(source.close))
                    except OSError:
                        logger.exception("File %s handle could not be closed", self._file_id)
