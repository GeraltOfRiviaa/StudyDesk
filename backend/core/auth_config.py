import os
import re
from dataclasses import dataclass
from ipaddress import ip_network
from urllib.parse import urlsplit


LOCAL_FRONTEND_ORIGINS = "http://localhost:5173,http://127.0.0.1:5173"
CSRF_REQUEST_HEADER = "X-StudyDesk-Request"


@dataclass(frozen=True)
class RefillLimit:
    burst: int
    refill_seconds: int


@dataclass(frozen=True)
class AuthLimits:
    login: RefillLimit = RefillLimit(12, 1)
    registration: RefillLimit = RefillLimit(30, 2)
    account_creation: RefillLimit = RefillLimit(40, 60)
    password_concurrency: int = 2


def load_auth_limits() -> AuthLimits:
    def positive_int(name: str, default: int) -> int:
        raw = os.getenv(name, str(default))
        # Bound operator input so time calculations stay within a practical numeric range.
        if not raw.isascii() or not raw.isdecimal() or len(raw) > 9 or int(raw) == 0:
            raise RuntimeError(f"{name} must be an integer between 1 and 999999999.")
        return int(raw)

    def refill_limit(prefix: str, default: RefillLimit) -> RefillLimit:
        return RefillLimit(
            positive_int(f"{prefix}_BURST", default.burst),
            positive_int(f"{prefix}_REFILL_SECONDS", default.refill_seconds),
        )

    return AuthLimits(
        login=refill_limit("AUTH_LOGIN_GLOBAL", AuthLimits.login),
        registration=refill_limit("AUTH_REGISTRATION", AuthLimits.registration),
        account_creation=refill_limit("AUTH_ACCOUNT_CREATION", AuthLimits.account_creation),
        password_concurrency=positive_int("AUTH_PASSWORD_CONCURRENCY", AuthLimits.password_concurrency),
    )


def load_jwt_secret() -> str:
    secret = os.getenv("JWT_SECRET", "")
    normalized = secret.lower()
    # These checks catch common placeholders. The documented generator supplies randomness.
    if (
        not re.fullmatch(r"[0-9a-fA-F]{64}", secret)
        or len(set(normalized)) < 8
        or any(normalized == normalized[:size] * (64 // size) for size in (8, 16, 32))
    ):
        raise RuntimeError("JWT_SECRET must be generated using secrets.token_hex(32).")
    return secret


def url_origin(value: str, *, bare: bool = False) -> str | None:
    if any(char.isspace() for char in value) or "\\" in value:
        return None
    try:
        url = urlsplit(value)
        port = url.port
    except ValueError:
        return None
    if (
        url.scheme not in {"http", "https"}
        or not url.hostname
        or "@" in url.netloc
        or "*" in url.netloc
        or (bare and (url.path or "?" in value or "#" in value))
    ):
        return None
    host = f"[{url.hostname}]" if ":" in url.hostname else url.hostname
    default_port = 443 if url.scheme == "https" else 80
    suffix = f":{port}" if port is not None and port != default_port else ""
    return f"{url.scheme}://{host}{suffix}"


def load_frontend_origins() -> tuple[str, ...]:
    entries = os.getenv("FRONTEND_ORIGINS", LOCAL_FRONTEND_ORIGINS).split(",")
    origins = []
    for entry in entries:
        origin = url_origin(entry.strip(), bare=True)
        if origin is None:
            raise RuntimeError("FRONTEND_ORIGINS must contain exact HTTP or HTTPS origins.")
        origins.append(origin)
    return tuple(dict.fromkeys(origins))


def load_secure_cookie_flag() -> bool:
    value = os.getenv("AUTH_COOKIE_SECURE", "false").strip().lower()
    if value not in {"true", "false"}:
        raise RuntimeError("AUTH_COOKIE_SECURE must be true or false.")
    return value == "true"


def validate_trusted_proxy_config() -> None:
    for entry in os.getenv("FORWARDED_ALLOW_IPS", "").split(","):
        if not entry.strip():
            continue
        try:
            net = ip_network(entry, strict=True)
        except ValueError:
            raise RuntimeError("FORWARDED_ALLOW_IPS must contain trusted proxy IPs or networks.") from None
        if net.prefixlen == 0:
            raise RuntimeError("FORWARDED_ALLOW_IPS must not trust every address.")
