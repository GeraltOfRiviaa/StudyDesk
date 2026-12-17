from pydantic import BaseModel, Field


class CodedError(BaseModel):
    code: str | None = Field(default=None, description="Stable application error code, when available")
    params: dict[str, int | float] | None = Field(default=None, description="Safe parameters for the translated message")


class ValidationIssue(BaseModel):
    loc: list[str | int]
    msg: str
    type: str
    ctx: dict[str, int | float] | None = Field(default=None, description="Safe numeric validation limits")
