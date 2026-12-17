from math import isfinite

from fastapi import HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse


_NUMERIC_PARAMS = frozenset({"min_length", "max_length", "gt", "ge", "lt", "le", "limit"})


class ApiError(HTTPException):
    """An English diagnostic with a stable code for clients."""

    def __init__(self, status_code: int, detail=None, headers=None, *, code: str, params=None):
        super().__init__(status_code, detail=detail, headers=headers)
        self.code = code
        self.params = params


async def api_error_response(_request: Request, error: ApiError) -> JSONResponse:
    content = {"code": error.code, "detail": error.detail}
    if error.params:
        content["params"] = error.params
    return JSONResponse(content, status_code=error.status_code, headers=error.headers)


def validation_details(issues: list[dict]) -> list[dict]:
    details = []
    for issue in issues:
        kind = issue["type"]
        # Pydantic context can hold user input and exception objects. Keep only numeric limits.
        params = {
            key: value for key, value in (issue.get("ctx") or {}).items()
            if key in _NUMERIC_PARAMS and type(value) in (int, float) and isfinite(value)
        }
        location = issue["loc"]
        # Unexpected field names come from the request and can contain arbitrary input.
        if kind in {"extra_forbidden", "invalid_key"}:
            location = location[:1]
        message = issue["msg"]
        if kind in {"value_error", "assertion_error"}:
            message = "Invalid value"
        detail = {"type": kind, "loc": list(location), "msg": message}
        if params:
            detail["ctx"] = params
        details.append(detail)
    return details


async def request_validation_response(_request: Request, error: RequestValidationError) -> JSONResponse:
    return JSONResponse({"detail": validation_details(error.errors())}, status_code=422)
