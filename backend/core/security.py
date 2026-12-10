from asyncio import Lock
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from weakref import WeakValueDictionary

import bcrypt
import jwt
from bson import ObjectId
from bson.errors import InvalidId
from fastapi import Cookie, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

from database import db
from core.async_work import finish_on_cancel
from core.indexes import SIMPLE_COLLATION
from models.types import password_fits_bcrypt
from models.users import UserPublic



CREDENTIALS_ERROR = HTTPException(
        status_code=401,
        detail="Invalid credentials",
        headers={"WWW-Authenticate": "Bearer"},
        )
users_collection = db["users"]

JWT_ALGORITHM = "HS256"
SESSION_DURATION = timedelta(days=7)
BCRYPT_ROUNDS = 12
# A hash of discarded random bytes at the same cost as new passwords.
_DUMMY_PASSWORD_HASH = "$2b$12$A9f739fREMyQfl2ah7EEDuBcTYHBBvnkLkJIb13DmVxv0B7EQbADS"
_account_write_locks: WeakValueDictionary[str, Lock] = WeakValueDictionary()


def _hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt(rounds=BCRYPT_ROUNDS)).decode("ascii")


async def hash_password(password: str) -> str:
    # Keep the caller's password-work slot until bcrypt finishes, even after cancellation.
    return await finish_on_cancel(run_in_threadpool(_hash_password, password))


def _check_password(password: str, hashed: str) -> bool:
    return bcrypt.checkpw(password.encode("utf-8"), hashed.encode("ascii"))


async def verify_password(password: str, hashed: str | None) -> bool:
    if not isinstance(hashed, str) or not hashed or not password_fits_bcrypt(password):
        return False
    try:
        # Bcrypt work runs off the request event loop. A malformed stored hash cannot authenticate.
        return await finish_on_cancel(run_in_threadpool(_check_password, password, hashed))
    except ValueError:
        return False


def _check_login_password(password: str, hashed: str | None) -> bool:
    if isinstance(hashed, str) and hashed and password_fits_bcrypt(password):
        try:
            return _check_password(password, hashed)
        except ValueError:
            pass

    # A missing hash, malformed hash or oversized password must not make a failed login cheap.
    _check_password("studydesk-login-probe", _DUMMY_PASSWORD_HASH)
    return False


async def auth_user(username: str, password: str) -> dict | None:
    user = await users_collection.find_one({"username": username}, collation=SIMPLE_COLLATION)
    hashed = user.get("password_hash") if user else None
    if await finish_on_cancel(run_in_threadpool(_check_login_password, password, hashed)):
        return user
    return None


def generate_token(user: dict, secret: str) -> str:
    payload = {
        "sub": str(user["_id"]),
        "username": user["username"],
        "exp": datetime.now(timezone.utc) + SESSION_DURATION,
    }
    return jwt.encode(payload, secret, algorithm=JWT_ALGORITHM)


async def get_current_user(request: Request, access_token: str | None = Cookie(default=None)) -> UserPublic:
    if not access_token:
        raise CREDENTIALS_ERROR
    try:
        payload = jwt.decode(
            access_token,
            request.app.state.jwt_secret,
            algorithms=[JWT_ALGORITHM],
            options={"require": ["exp", "sub"]},
        )
        if type(payload["exp"]) is not int or not isinstance(payload["sub"], str):
            raise CREDENTIALS_ERROR
        user_id = ObjectId(payload["sub"])
    except (jwt.InvalidTokenError, InvalidId, TypeError, ValueError, OverflowError):
        raise CREDENTIALS_ERROR from None

    # Account deletion invalidates a token even when its signature and expiration are still valid.
    user = await users_collection.find_one({"_id": user_id})
    if not user:
        raise CREDENTIALS_ERROR

    return UserPublic(
        id=user["_id"],
        email=user["email"],
        username=user["username"],
        created_at=user["created_at"],
    )


async def get_account_writer(user: UserPublic = Depends(get_current_user)):
    """Acquire once at the router boundary. Core helpers must not reacquire this lock."""
    async with account_writer(user):
        yield user


@asynccontextmanager
async def account_writer(user: UserPublic):
    async with account_lock(ObjectId(user.id)):
        # Deletion may have finished while this request waited for the lock.
        if not await users_collection.find_one({"_id": ObjectId(user.id)}, {"_id": 1}):
            raise CREDENTIALS_ERROR
        yield


@asynccontextmanager
async def account_lock(user_id: ObjectId):
    """Serialize writes for an owner, including recovery after account deletion."""
    # Waiters and holders keep a strong local reference. The weak entry expires once they all exit.
    lock = _account_write_locks.setdefault(str(user_id), Lock())
    async with lock:
        yield
