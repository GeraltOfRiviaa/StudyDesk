from collections.abc import Callable
from contextlib import contextmanager
from dataclasses import dataclass
from hashlib import blake2b
from math import ceil
from secrets import token_bytes
from time import monotonic


from core.auth_config import AuthLimits, RefillLimit
from core.api_errors import ApiError


ACCOUNT_LIMITS = {
    "change_password": (5, 300),
    "delete_account": (5, 300),
}
USERNAME_LIMIT = RefillLimit(5, 15)


@dataclass
class AttemptWindow:
    expires_at: float
    attempts: int = 1


@dataclass
class RefillBucket:
    limit: RefillLimit
    full_at: float = 0

    def retry_after(self, now: float) -> float:
        # One attempt is available as soon as the remaining debt fits within burst minus one.
        return self.full_at - now - (self.limit.burst - 1) * self.limit.refill_seconds

    def spend(self, now: float) -> None:
        self.full_at = max(self.full_at, now) + self.limit.refill_seconds


class AuthLimiter:
    def __init__(
        self, limits: AuthLimits = AuthLimits(), *, capacity: int = 4096, clock: Callable[[], float] = monotonic,
    ):
        self.capacity = capacity
        self.clock = clock
        self.windows: dict[str, dict[str, AttemptWindow]] = {operation: {} for operation in ACCOUNT_LIMITS}
        self.login_buckets: dict[bytes, RefillBucket] = {}
        self._key = token_bytes(32)
        self._login_prune_at = 0.0
        self._global_login = RefillBucket(limits.login)
        self._registration = RefillBucket(limits.registration)
        self._account_creation = RefillBucket(limits.account_creation)
        self._password_capacity = limits.password_concurrency
        self._passwords_in_flight = 0
        self._registration_in_flight = False

    @contextmanager
    def login_attempt(self, username: str):
        key = blake2b(username.strip().encode("utf-8"), key=self._key, digest_size=32).digest()
        now = self.clock()
        bucket = self.login_buckets.get(key)
        if bucket is not None:
            self._check_bucket(bucket, now)
        self._check_bucket(self._global_login, now)

        with self.password_work():
            # Admission is synchronous on the API event loop. A rejected request spends neither budget.
            if bucket is None:
                self._make_login_space(now)
                self.login_buckets[key] = bucket = RefillBucket(USERNAME_LIMIT)
            bucket.spend(now)
            self._global_login.spend(now)
            yield

    def _make_login_space(self, now: float) -> None:
        if len(self.login_buckets) < self.capacity:
            return
        # A previous scan can only underestimate the next expiry if an active key was used again.
        if now >= self._login_prune_at:
            self.login_buckets = {
                key: bucket for key, bucket in self.login_buckets.items() if bucket.full_at > now
            }
            if len(self.login_buckets) < self.capacity:
                return
            self._login_prune_at = min(bucket.full_at for bucket in self.login_buckets.values())
        self._reject(self._login_prune_at - now)

    @contextmanager
    def registration_attempt(self):
        now = self.clock()
        self._check_bucket(self._registration, now)
        self._registration.spend(now)
        self._check_bucket(self._account_creation, now)
        # One registration at a time can pass the conflict precheck and commit creation capacity.
        with self.password_work(registration=True):
            yield

    def start_account_creation(self) -> None:
        """Spend the creation budget inside an admitted registration, just before hashing."""
        self._account_creation.spend(self.clock())

    @contextmanager
    def password_work(self, *, registration: bool = False):
        if self._passwords_in_flight >= self._password_capacity or (registration and self._registration_in_flight):
            self._reject(1)
        self._passwords_in_flight += 1
        if registration:
            self._registration_in_flight = True
        try:
            yield
        finally:
            self._passwords_in_flight -= 1
            if registration:
                self._registration_in_flight = False

    def check(self, operation: str, identity: str) -> None:
        limit, duration = ACCOUNT_LIMITS[operation]
        windows = self.windows[operation]
        now = self.clock()
        window = windows.get(identity)
        if window is not None and window.expires_at > now:
            if window.attempts >= limit:
                self._reject(window.expires_at - now)
            window.attempts += 1
            return

        if window is None and len(windows) >= self.capacity:
            for key in [key for key, entry in windows.items() if entry.expires_at <= now]:
                del windows[key]
            # Keep active counters at capacity so a flood of new identities cannot reset a limit.
            if len(windows) >= self.capacity:
                self._reject(min(entry.expires_at for entry in windows.values()) - now)

        windows[identity] = AttemptWindow(expires_at=now + duration)

    def _check_bucket(self, bucket: RefillBucket, now: float) -> None:
        if (seconds := bucket.retry_after(now)) > 0:
            self._reject(seconds)

    @staticmethod
    def _reject(seconds: float) -> None:
        raise ApiError(
            status_code=429,
            detail="Too many attempts. Try again later.",
            headers={"Retry-After": str(max(1, ceil(seconds)))},
            code="rate_limited",
        )
