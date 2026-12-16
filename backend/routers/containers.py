import logging
from contextlib import contextmanager
from typing import Annotated

from fastapi import APIRouter, Body, Depends, Security
from fastapi.security import APIKeyCookie
from pydantic import BaseModel
from pymongo.errors import PyMongoError

from core import containers
from core.security import get_account_writer, get_current_user
from models.api_errors import CodedError, ValidationIssue
from models.container import (
    ContainerCreateRequest,
    ContainerDeleted,
    ContainerLayoutBatch,
    ContainerLayoutConflict,
    ContainerLayoutInterrupted,
    ContainerPublic,
    ContainerSettingsUpdate,
    ContainerSnapshot,
)
from models.types import CanonicalObjectId
from models.users import UserPublic
from core.api_errors import ApiError


class ContainerError(CodedError):
    detail: str


class ContainerInputIssue(ValidationIssue):
    pass


class ContainerValidationError(CodedError):
    detail: list[ContainerInputIssue]


class ContainerConflictResponse(CodedError):
    detail: str | ContainerLayoutConflict


class ContainerWriteError(CodedError):
    detail: str | ContainerLayoutInterrupted


logger = logging.getLogger(__name__)
session_cookie = APIKeyCookie(name="access_token", scheme_name="SessionCookie", auto_error=False)
router = APIRouter(
    prefix="/containers", tags=["Containers"], dependencies=[Security(session_cookie)],
    responses={401: {"model": ContainerError, "description": "A valid access_token cookie is required"}},
)

ORIGIN_ERROR = {"model": ContainerError, "description": "The request origin is not allowed"}
NOT_FOUND = {"model": ContainerError, "description": "The referenced container or visible item is unavailable"}
INVALID_TAGS = {"model": ContainerError, "description": "A supplied tag is missing or belongs to another user"}
VALIDATION_ERROR = {"model": ContainerValidationError, "description": "Invalid container settings, layout, or ID"}
DATABASE_ERROR = {"model": ContainerWriteError, "description": "The operation could not be completed or confirmed"}
CONFLICT = {
    "model": ContainerConflictResponse,
    "description": "The dashboard is full, the snapshot changed, or the layout is invalid",
}
LAYOUT_CONFLICT = {
    **CONFLICT,
    "description": "The layout snapshot is stale, rectangles overlap, or no valid movement sequence is available",
    "content": {"application/json": {"example": {"detail": {
        "code": "layout_stale", "message": "The dashboard layout changed. Reload before saving.", "breakpoint": "desktop",
    }}}},
}
LAYOUT_DATABASE_ERROR = {
    **DATABASE_ERROR,
    "description": "Saving stopped. Confirmed steps can include temporary placements. Reload before retrying",
    "content": {"application/json": {"example": {"detail": {
        "code": "layout_interrupted",
        "message": "Could not confirm the layout save. Reload the dashboard before retrying.",
        "confirmed": [{
            "id": "abcdef0123456789abcdef01", "breakpoint": "desktop",
            "rectangle": {"x": 0, "y": 8, "w": 3, "h": 2}, "phase": "temporary",
        }],
        "uncertain": None,
        "pending_create_id": None,
    }}}},
}
CREATE_EXAMPLE = {
    "calendar": {
        "summary": "Add a calendar with client-chosen rectangles",
        "value": {
            "title": "Course calendar",
            "type": "event",
            "view": "calendar",
            "layout": {
                "desktop": {"x": 0, "y": 4, "w": 4, "h": 4},
                "tablet": {"x": 0, "y": 0, "w": 3, "h": 4},
                "mobile": {"x": 0, "y": 0, "w": 2, "h": 4},
            },
            "expected_versions": {"desktop": "a" * 64, "tablet": "b" * 64, "mobile": "c" * 64},
        },
    },
}
LAYOUT_EXAMPLE = {
    "move": {
        "summary": "Move one desktop rectangle",
        "description": "Use the desktop version returned by the latest dashboard snapshot.",
        "value": {
            "expected_versions": {"desktop": "a" * 64},
            "items": [{
                "id": "abcdef0123456789abcdef01",
                "layout": {"desktop": {"x": 3, "y": 0, "w": 3, "h": 2}},
            }],
        },
    },
}


@contextmanager
def _database_operation():
    try:
        yield
    except PyMongoError as error:
        logger.warning("Container database operation failed (%s)", type(error).__name__)
        raise ApiError(503, "Could not complete the container operation. Reload before retrying.", code="container_operation_failed") from None


@router.get("/", response_model=ContainerSnapshot, responses={503: DATABASE_ERROR})
async def list_containers(user: UserPublic = Depends(get_current_user)):
    """Return the owner's containers and a version token for each breakpoint."""
    with _database_operation():
        return await containers.list_containers(user.id)


@router.post("/", status_code=201, response_model=ContainerPublic, responses={
    400: INVALID_TAGS, 403: ORIGIN_ERROR, 404: NOT_FOUND, 409: CONFLICT, 422: VALIDATION_ERROR, 503: DATABASE_ERROR,
})
async def create_container(
    data: Annotated[ContainerCreateRequest, Body(openapi_examples=CREATE_EXAMPLE)],
    user: UserPublic = Depends(get_account_writer),
):
    """Create using client-supplied rectangles and current layout versions for all three breakpoints."""
    with _database_operation():
        return await containers.create_container(user.id, data)


# Register the static layout route ahead of the ID route.
@router.patch("/layout", response_model=ContainerSnapshot, responses={
    403: ORIGIN_ERROR, 404: NOT_FOUND, 409: LAYOUT_CONFLICT, 422: VALIDATION_ERROR, 503: LAYOUT_DATABASE_ERROR,
})
async def save_layouts(
    data: Annotated[ContainerLayoutBatch, Body(openapi_examples=LAYOUT_EXAMPLE)],
    user: UserPublic = Depends(get_account_writer),
):
    """Save rectangles for the submitted breakpoints using their current version tokens."""
    with _database_operation():
        return await containers.save_layouts(user.id, data)


@router.get("/{container_id}", response_model=ContainerPublic, responses={
    404: NOT_FOUND, 422: VALIDATION_ERROR, 503: DATABASE_ERROR,
})
async def read_container(container_id: CanonicalObjectId, user: UserPublic = Depends(get_current_user)):
    with _database_operation():
        return await containers.read_container(user.id, container_id)


@router.patch("/{container_id}", response_model=ContainerPublic, responses={
    400: INVALID_TAGS, 403: ORIGIN_ERROR, 404: NOT_FOUND, 409: CONFLICT, 422: VALIDATION_ERROR, 503: DATABASE_ERROR,
})
async def update_container(
    container_id: CanonicalObjectId, data: ContainerSettingsUpdate, user: UserPublic = Depends(get_account_writer),
):
    """Change container settings. Layout changes use the layout batch route."""
    with _database_operation():
        return await containers.update_container(user.id, container_id, data)


@router.delete("/{container_id}", response_model=ContainerDeleted, responses={
    403: ORIGIN_ERROR, 404: NOT_FOUND, 422: VALIDATION_ERROR, 503: DATABASE_ERROR,
})
async def delete_container(container_id: CanonicalObjectId, user: UserPublic = Depends(get_account_writer)):
    """Delete the container while retaining its displayed items and references."""
    with _database_operation():
        await containers.delete_container(user.id, container_id)
    return ContainerDeleted(deleted=1)
