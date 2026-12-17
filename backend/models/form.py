from collections.abc import Sequence
from typing import Annotated, Self

from pydantic import AfterValidator, AliasChoices, AwareDatetime, BaseModel, ConfigDict, Field, model_validator

from models.types import (
    MAX_FORM_OPTIONS,
    MAX_FORM_QUESTIONS,
    Description,
    FormEntryId,
    OptionIds,
    PyObjectId,
    QuestionInputTypeEnum,
    QuestionsVersion,
    QuestionTitle,
    Tags,
    TimeToFinish,
    Title,
    UpdateModel,
)
from pydantic_core import PydanticCustomError


def _require_non_blank(text: str) -> str:
    if not text.strip():
        raise PydanticCustomError("text_blank", "text must contain a non-whitespace character")
    return text


FormTitle = Annotated[Title, AfterValidator(_require_non_blank)]
FormDescription = Annotated[Description, AfterValidator(_require_non_blank)]
QuestionPrompt = Annotated[QuestionTitle, AfterValidator(_require_non_blank)]


class Option(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: FormEntryId
    answer: FormTitle
    description: FormDescription | None = None


class Question(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: FormEntryId
    title: QuestionPrompt
    input_type: QuestionInputTypeEnum
    options: Annotated[list[Option], Field(min_length=2, max_length=MAX_FORM_OPTIONS)]
    correct_options: Annotated[OptionIds, Field(min_length=1)]

    @model_validator(mode="after")
    def check_options(self) -> Self:
        # Option IDs only identify answers within this question.
        option_ids = {option.id for option in self.options}
        if len(option_ids) != len(self.options):
            raise PydanticCustomError("duplicate_option_ids", "option IDs must be unique within the question")
        for correct_id in self.correct_options:
            if correct_id not in option_ids:
                raise PydanticCustomError("correct_option_missing", "A correct option ID is missing from options")

        if self.input_type == QuestionInputTypeEnum.true_false and len(self.options) != 2:
            raise PydanticCustomError("true_false_option_count", "true_false must have exactly two options")
        if self.input_type != QuestionInputTypeEnum.multiple_choice and len(self.correct_options) != 1:
            raise PydanticCustomError("correct_option_count", f"{self.input_type.value} must have exactly one correct option")
        return self


class QuestionDB(Question):
    created_at: AwareDatetime
    updated_at: AwareDatetime


def _check_unique_question_ids(questions: Sequence[Question]) -> Sequence[Question]:
    if len({question.id for question in questions}) != len(questions):
        raise PydanticCustomError("duplicate_question_ids", "question IDs must be unique within the form")
    return questions


Questions = Annotated[
    list[Question],
    Field(max_length=MAX_FORM_QUESTIONS),
    AfterValidator(_check_unique_question_ids),
]
StoredQuestions = Annotated[
    list[QuestionDB],
    Field(max_length=MAX_FORM_QUESTIONS),
    AfterValidator(_check_unique_question_ids),
]


class FormBase(BaseModel):
    title: FormTitle
    description: FormDescription | None = None
    questions: Questions
    tags: Tags
    time_to_finish: TimeToFinish | None = None


class EmptyFormCreate(FormBase):
    model_config = ConfigDict(extra="forbid")

    questions: list[Question] = Field(default_factory=list, max_length=0)


class FormMetadataUpdate(UpdateModel):
    # Omitted fields stay out of the update. Explicit nulls only clear optional fields.
    title: FormTitle = Field(default_factory=lambda: None)
    description: FormDescription | None = None
    tags: Tags = Field(default_factory=lambda: None)
    time_to_finish: TimeToFinish | None = None


class FormQuestionsReplace(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_questions_version: QuestionsVersion
    questions: Questions
    confirm: Annotated[bool, Field(strict=True)] = False


class FormListItem(BaseModel):
    id: PyObjectId = Field(validation_alias=AliasChoices("_id", "id"))
    title: FormTitle
    tags: Tags
    created_at: AwareDatetime
    updated_at: AwareDatetime


class FormPublic(FormBase):
    id: PyObjectId = Field(validation_alias=AliasChoices("_id", "id"))
    questions: StoredQuestions
    questions_version: QuestionsVersion = 1
    created_at: AwareDatetime
    updated_at: AwareDatetime


class FormDB(FormPublic):
    id: PyObjectId = Field(validation_alias=AliasChoices("_id", "id"), serialization_alias="_id")
    user_id: PyObjectId


class FormCreated(BaseModel):
    inserted_id: PyObjectId


class FormDeleted(BaseModel):
    deleted: int
