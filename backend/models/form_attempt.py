from pydantic import AwareDatetime, BaseModel

from models.form import FormDescription, FormTitle, QuestionPrompt
from models.types import FormEntryId, PyObjectId, QuestionInputTypeEnum, QuestionsVersion


class AttemptOption(BaseModel):
    id: FormEntryId
    answer: FormTitle
    description: FormDescription | None = None


class AttemptQuestion(BaseModel):
    id: FormEntryId
    title: QuestionPrompt
    input_type: QuestionInputTypeEnum
    options: list[AttemptOption]


class FormAttemptStarted(BaseModel):
    attempt_id: PyObjectId
    form_id: PyObjectId
    title: FormTitle
    description: FormDescription | None
    questions_version: QuestionsVersion
    started_at: AwareDatetime
    deadline: AwareDatetime | None
    expires_at: AwareDatetime
    questions: list[AttemptQuestion]
