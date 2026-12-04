from typing import Annotated

from bson import ObjectId
from pydantic import AfterValidator, AliasChoices, AwareDatetime, BaseModel, ConfigDict, Field

from models.form import FormDB
from models.form_attempt import AttemptQuestion
from models.types import (
    MAX_BSON_INT32,
    MAX_FORM_OPTIONS,
    MAX_FORM_QUESTIONS,
    FormEntryId,
    OptionIds,
    PyObjectId,
    QuestionInputTypeEnum,
    QuestionsVersion,
    ResultsRevision,
    Score,
)


FinishTime = Annotated[int, Field(strict=True, ge=0, le=MAX_BSON_INT32)]
Points = Annotated[int, Field(strict=True, ge=0, le=MAX_FORM_QUESTIONS * MAX_FORM_OPTIONS)]


class Answer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question_id: FormEntryId
    option_ids: OptionIds


def _check_unique_questions(answers: list[Answer]) -> list[Answer]:
    if len({answer.question_id for answer in answers}) != len(answers):
        raise ValueError("each question can be answered only once")
    return answers


Answers = Annotated[list[Answer], Field(max_length=MAX_FORM_QUESTIONS), AfterValidator(_check_unique_questions)]


class FormAttemptSubmit(BaseModel):
    model_config = ConfigDict(extra="forbid")

    answers: Answers


class FormResponseBase(BaseModel):
    answers: Answers
    finish_time: FinishTime | None = None


class FormResponseCreate(FormResponseBase):
    model_config = ConfigDict(extra="forbid")

    questions_version: QuestionsVersion


class FormResponseDB(FormResponseBase):
    id: PyObjectId = Field(validation_alias=AliasChoices("_id", "id"), serialization_alias="_id")
    form_id: PyObjectId
    user_id: PyObjectId
    score: Score
    result: str | None = None
    created_at: AwareDatetime


class FormResultQuestion(AttemptQuestion):
    correct_options: OptionIds
    selected_option_ids: OptionIds
    earned_points: Points
    max_points: Points


class FormResultSummary(BaseModel):
    id: PyObjectId = Field(validation_alias=AliasChoices("_id", "id"))
    form_id: PyObjectId
    questions_version: QuestionsVersion | None = None
    earned_points: Points | None = None
    max_points: Points | None = None
    score: Score
    finish_time: FinishTime | None = None
    created_at: AwareDatetime


class FormResult(FormResultSummary):
    answers: Answers
    questions: list[FormResultQuestion] | None = None


class PaginatedFormResults(BaseModel):
    items: list[FormResultSummary]
    next_cursor: str | None
    has_more: bool
    results_revision: ResultsRevision


def validate_response_against_form(
    response: FormResponseCreate,
    form: FormDB,
    *,
    form_id: str | ObjectId,
    user_id: str | ObjectId,
) -> None:
    # The caller supplies the target form ID and authenticated user ID separately from the answer payload.
    if not ObjectId.is_valid(form_id) or ObjectId(form_id) != ObjectId(form.id):
        raise ValueError("form_id does not match the form")
    if not ObjectId.is_valid(user_id) or ObjectId(user_id) != ObjectId(form.user_id):
        raise ValueError("user_id does not match the form owner")
    if response.questions_version != form.questions_version:
        raise ValueError("questions_version does not match the current form version")

    # Index by ID so reordered questions still match their answers.
    questions_by_id = {question.id: question for question in form.questions}
    for answer in response.answers:
        question = questions_by_id.get(answer.question_id)
        if question is None:
            raise ValueError(f"unknown question ID {answer.question_id}")

        if question.input_type != QuestionInputTypeEnum.multiple_choice and len(answer.option_ids) > 1:
            raise ValueError(f"question {question.id} accepts at most one selected option")

        available_ids = {option.id for option in question.options}
        for option_id in answer.option_ids:
            if option_id not in available_ids:
                raise ValueError(f"option ID {option_id} does not belong to question {question.id}")
