from datetime import datetime, timezone
from functools import cache
from typing import Annotated, Self
from zoneinfo import ZoneInfo, available_timezones

from bson import ObjectId
from pydantic import (
    AfterValidator,
    AliasChoices,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

from models.types import (
    MAX_BSON_INT64,
    Description,
    EventDate,
    Exceptions,
    Interval,
    PyObjectId,
    Reminders,
    RepetitionTypesEnum,
    Tags,
    TargetDays,
    Title,
    UpdateModel,
)


@cache
def _iana_timezone_keys() -> set[str]:
    # ZoneInfo can also open system files such as localtime. Accept IANA keys only.
    return available_timezones() - {"localtime", "posixrules"}


def _validate_timezone(value: str) -> str:
    if value not in _iana_timezone_keys():
        raise ValueError("timezone must be a valid IANA timezone, such as Europe/Prague")
    return value


def _as_utc(value: datetime) -> datetime:
    try:
        return value.astimezone(timezone.utc)
    except OverflowError as error:
        raise ValueError("datetime is out of range in UTC") from error


def _canonical_event_id(value: str) -> str:
    if not ObjectId.is_valid(value):
        raise ValueError("Invalid ObjectId")
    return value.lower()


def _normalize_event_tags(tags: list[str]) -> list[str]:
    # Hex casing can differ between strings that refer to the same BSON ObjectId.
    normalized = [_canonical_event_id(tag) for tag in tags]
    if len(set(normalized)) != len(normalized):
        raise ValueError("duplicate tag IDs are not allowed")
    return normalized


EventTitle = Annotated[Title, StringConstraints(pattern=r"\S")]
EventDescription = Annotated[Description, StringConstraints(pattern=r"\S")]
UTCDateTime = Annotated[AwareDatetime, AfterValidator(_as_utc)]
EventTimezone = Annotated[str, AfterValidator(_validate_timezone)]
DurationMinutes = Annotated[int, Field(strict=True, gt=0, le=MAX_BSON_INT64)]
EventObjectId = Annotated[PyObjectId, AfterValidator(_canonical_event_id)]
EventTags = Annotated[Tags, AfterValidator(_normalize_event_tags)]


class EventRepetition(BaseModel):
    model_config = ConfigDict(extra="forbid")

    repetition_type: RepetitionTypesEnum
    interval: Interval = 1
    target_day: TargetDays = Field(default_factory=list)
    until: EventDate | None = None

    @model_validator(mode="after")
    def validate_target_day(self) -> Self:
        if self.repetition_type == RepetitionTypesEnum.weekly:
            if not self.target_day:
                raise ValueError("target_day requires at least one weekday for weekly repetition")
        elif self.target_day:
            raise ValueError("target_day is only used for weekly repetition")
        return self


class EventBase(BaseModel):
    title: EventTitle
    description: EventDescription | None = None
    start_time: UTCDateTime
    duration_minutes: DurationMinutes | None = None
    timezone: EventTimezone
    repetition: EventRepetition | None = None
    exceptions: Exceptions = Field(default_factory=list)
    reminders: Reminders = Field(default_factory=list)
    tags: EventTags = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_series(self) -> Self:
        if self.repetition is None and self.exceptions:
            raise ValueError("exceptions are only allowed for repeating events")

        # Compare calendar days in the series timezone, even when UTC is on a different day.
        try:
            local_start_date = self.start_time.astimezone(ZoneInfo(self.timezone)).date()
        except OverflowError as error:
            raise ValueError("start_time is out of range in the event timezone") from error
        if self.repetition and self.repetition.until is not None and self.repetition.until < local_start_date:
            raise ValueError("repetition.until cannot precede the event's starting local date")
        return self


class EventCreate(EventBase):
    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="after")
    def validate_future_start(self) -> Self:
        if self.start_time < datetime.now(timezone.utc):
            raise ValueError("start_time cannot be in the past")
        return self


class EventPublic(EventBase):
    id: EventObjectId = Field(validation_alias=AliasChoices("_id", "id"))
    created_at: UTCDateTime
    updated_at: UTCDateTime


class EventDB(EventPublic):
    id: EventObjectId = Field(validation_alias=AliasChoices("_id", "id"), serialization_alias="_id")
    user_id: EventObjectId

    def to_mongo(self) -> dict:
        document = self.model_dump(by_alias=True)
        document["_id"] = ObjectId(self.id)
        document["user_id"] = ObjectId(self.user_id)
        document["tags"] = [ObjectId(tag_id) for tag_id in self.tags]
        # BSON accepts datetimes but has no calendar-date type. Keep local dates as ISO strings.
        document["exceptions"] = [exception.isoformat() for exception in self.exceptions]
        if self.repetition is not None:
            document["repetition"] = self.repetition.model_dump(mode="json")
        return document


class EventUpdate(UpdateModel):
    # Omit fields to keep their values. An explicit null clears duration, description, or repetition.
    title: EventTitle = Field(default_factory=lambda: None)
    description: EventDescription | None = None
    start_time: UTCDateTime = Field(default_factory=lambda: None)
    duration_minutes: DurationMinutes | None = None
    timezone: EventTimezone = Field(default_factory=lambda: None)
    repetition: EventRepetition | None = None
    exceptions: Exceptions = Field(default_factory=lambda: None)
    reminders: Reminders = Field(default_factory=lambda: None)
    tags: EventTags = Field(default_factory=lambda: None)

    def apply_to(self, stored: EventDB) -> EventDB:
        # A supplied rule replaces the whole rule. Validate the merged series before writing it.
        changes = self.model_dump(exclude_unset=True)
        event = EventDB.model_validate({**stored.model_dump(), **changes})
        if event.start_time != stored.start_time and event.start_time < datetime.now(timezone.utc):
            raise ValueError("a changed start_time cannot be in the past")
        return event


class EventCreated(BaseModel):
    inserted_id: EventObjectId


class EventDeleted(BaseModel):
    deleted: int


class EventListItem(BaseModel):
    id: EventObjectId = Field(validation_alias=AliasChoices("_id", "id"))
    title: EventTitle
    tags: EventTags
    created_at: UTCDateTime
    updated_at: UTCDateTime


class EventOccurrencePublic(BaseModel):
    event_id: EventObjectId
    occurrence_date: EventDate
    start_time: UTCDateTime
    end_time: UTCDateTime | None
    title: EventTitle
    description: EventDescription | None
    tags: EventTags
    timezone: EventTimezone
    reminders: Reminders
    is_repeating: bool


class EventError(BaseModel):
    detail: str


class EventInputIssue(BaseModel):
    loc: list[str | int]
    msg: str
    type: str


class EventValidationResponse(BaseModel):
    detail: str | list[EventInputIssue]
