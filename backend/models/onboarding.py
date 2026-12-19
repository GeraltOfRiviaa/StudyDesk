from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


Walkthrough = Literal["note_table", "note", "file_catalog", "calendar", "quiz"]


class OnboardingProgress(BaseModel):
    completed: list[Walkthrough] = Field(default_factory=list)
    # Legacy accounts can use the checklist manually, even after their first completion.
    skipped: bool = True


class OnboardingCompletion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    walkthrough: Walkthrough
