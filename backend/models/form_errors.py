from typing import Literal

from pydantic import BaseModel

from models.api_errors import CodedError, ValidationIssue
from models.types import QuestionsVersion, ResultsRevision


class FormError(CodedError):
    detail: str


class FormInputIssue(ValidationIssue):
    pass


class FormValidationError(CodedError):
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


class FormQuestionEditError(CodedError):
    detail: str | FormConfirmationRequired | FormRevisionConflict


class FormResetError(CodedError):
    detail: str | FormRevisionConflict


FORM_AUTH_REQUIRED = {"model": FormError, "description": "A valid access_token cookie is required"}
FORM_ORIGIN_REJECTED = {"model": FormError, "description": "The request origin is not allowed"}
