import asyncio
from contextlib import asynccontextmanager, suppress
from typing import Annotated, Literal

from dotenv import load_dotenv
from fastapi import FastAPI, Depends, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pymongo import timeout as mongo_timeout
from pymongo.errors import PyMongoError

from core.api_errors import ApiError, api_error_response, request_validation_response
from core.auth_config import (
    CSRF_REQUEST_HEADER,
    load_auth_limits,
    load_frontend_origins,
    load_jwt_secret,
    load_secure_cookie_flag,
    url_origin,
    validate_trusted_proxy_config,
)
from core.collections import ITEM_COLLECTIONS
from core.file_config import load_file_settings
from core.file_deletion import FileDeletionService
from core.file_recovery import FileRecoveryService
from core.files import FileUploadService
from core.indexes import initialize_indexes
from core.limiter import AuthLimiter
from core.pagination import HAS_MORE_HEADER, NEXT_CURSOR_HEADER, InvalidCursor
from core.search import ItemSort, TagMatch, filtered_list
from core.storage import StorageError, inspect_storage_identity, verify_storage
from database import db
from models.users import UserPublic
from models.types import PyObjectId, Title, PaginatedItems, TypesEnum
from core.security import get_current_user
from routers import users, notes, tags, links, bulk, files, forms, form_responses, events, containers


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.jwt_secret = load_jwt_secret()
    app.state.auth_cookie_secure = load_secure_cookie_flag()
    validate_trusted_proxy_config()
    app.state.auth_limiter = AuthLimiter(load_auth_limits())
    file_settings = load_file_settings()
    storage_identity = await run_in_threadpool(verify_storage, file_settings.root)
    app.state.file_settings = file_settings
    app.state.file_storage_identity = storage_identity
    app.state.file_deletions = FileDeletionService(db, file_settings.root, storage_identity)
    # Finish index checks and builds before FastAPI accepts requests.
    await initialize_indexes(db)
    recovery = FileRecoveryService(db, file_settings, storage_identity, app.state.file_deletions)
    app.state.file_uploads = FileUploadService(file_settings, db[ITEM_COLLECTIONS[TypesEnum.file]], recovery.state)
    await recovery.run_startup()
    task = asyncio.create_task(recovery.run_periodically(), name="file-recovery")
    try:
        yield
    finally:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


async def protect_browser_writes(request: Request, call_next):
    if request.method in {"GET", "HEAD", "OPTIONS"}:
        return await call_next(request)

    origins = request.headers.getlist("origin")
    referers = request.headers.getlist("referer")
    allowed_origins = request.app.state.frontend_origins
    if origins:
        allowed = len(origins) == 1 and origins[0] in allowed_origins
    elif referers:
        allowed = len(referers) == 1 and url_origin(referers[0]) in allowed_origins
    else:
        # Direct clients can opt in explicitly. A foreign browser cannot send this header without preflight.
        allowed = request.headers.getlist(CSRF_REQUEST_HEADER) == ["1"]
    if not allowed:
        return JSONResponse({"code": "origin_forbidden", "detail": "Request origin is not allowed."}, status_code=403)
    return await call_next(request)


async def get_items(
    q: Annotated[Title | None, Query()] = None,
    ids: Annotated[
        list[PyObjectId] | None, Query(max_length=100)
    ] = None,
    tags: Annotated[
        list[PyObjectId] | None, Query(max_length=100)
    ] = None,
    match: TagMatch | None = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 30,
    cursor: str | None = None,
    sort: ItemSort = "updated_at",
    order: Literal["asc", "desc"] = "desc",
    collections: Annotated[list[str] | None, Query()] = None,
    include_description: Annotated[bool, Query(description="Include existing descriptions for catalog listings")] = False,
    user: UserPublic = Depends(get_current_user),
):
    return await filtered_list(
        user_id=user.id,
        collections=collections,
        q=q,
        ids=ids,
        tags=tags,
        match=match,
        limit=limit,
        cursor=cursor,
        sort=sort,
        order=order,
        include_description=include_description,
    )


async def invalid_cursor_response(_request: Request, _error: InvalidCursor) -> JSONResponse:
    return JSONResponse({"code": "cursor_invalid", "detail": "Invalid cursor"}, status_code=422)


async def health_live() -> Response:
    return Response(status_code=204)


async def health_ready(request: Request) -> Response:
    state = request.app.state
    try:
        # Bound the ping and directory lookup without changing application query timeouts.
        async with asyncio.timeout(2):
            with mongo_timeout(1):
                await db.command("ping")
            # Compare with the startup identity in case the mount disappeared or was replaced.
            identity = await run_in_threadpool(inspect_storage_identity, state.file_settings.root)
    except (TimeoutError, PyMongoError, OSError, StorageError):
        return Response(status_code=503)
    return Response(status_code=204 if identity == state.file_storage_identity else 503)


def create_app() -> FastAPI:
    origins = load_frontend_origins()
    app = FastAPI(lifespan=lifespan, swagger_ui_parameters={"persistAuthorization": True})
    app.state.frontend_origins = origins
    app.add_exception_handler(InvalidCursor, invalid_cursor_response)
    app.add_exception_handler(ApiError, api_error_response)
    app.add_exception_handler(RequestValidationError, request_validation_response)
    app.include_router(users.router)
    app.include_router(notes.router)
    app.include_router(tags.router)
    app.include_router(links.router)
    app.include_router(bulk.router)
    app.include_router(files.router)
    app.include_router(forms.router)
    app.include_router(form_responses.router)
    app.include_router(events.router)
    app.include_router(containers.router)
    app.get("/health/live", status_code=204, include_in_schema=False)(health_live)
    app.get("/health/ready", status_code=204, include_in_schema=False)(health_ready)
    app.get("/library", response_model=PaginatedItems, response_model_exclude_unset=True)(get_items)

    app.middleware("http")(protect_browser_writes)
    # CORS wraps the CSRF guard and handlers so their 403 and 429 responses carry CORS headers.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["Authorization", "Content-Type", CSRF_REQUEST_HEADER],
        expose_headers=["Retry-After", HAS_MORE_HEADER, NEXT_CURSOR_HEADER],
    )
    return app


load_dotenv()
app = create_app()
