from typing import Literal

from pydantic import BaseModel

from models.types import QuestionsVersion, ResultsRevision


class FormError(BaseModel):
    detail: str


class FormInputIssue(BaseModel):
    loc: list[str | int]
    msg: str
    type: str


class FormValidationError(BaseModel):
    # FastAPI reports request validation as a list. A Forms validator can also report a message.
    detail: str | list[FormInputIssue]


class FormConfirmationRequired(BaseModel):
    message: str
    confirmation_required: Literal[True]
    result_count: int


class FormRevisionConflict(BaseModel):
    message: str
    questions_version: QuestionsVersion | None = None
    results_revision: ResultsRevision | None = None


class FormQuestionEditError(BaseModel):
    detail: str | FormConfirmationRequired | FormRevisionConflict


class FormResetError(BaseModel):
    detail: str | FormRevisionConflict


FORM_AUTH_REQUIRED = {"model": FormError, "description": "A valid access_token cookie is required"}
FORM_ORIGIN_REJECTED = {"model": FormError, "description": "The request origin is not allowed"}
