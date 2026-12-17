from pydantic import  Field, BeforeValidator,  StringConstraints, AwareDatetime, AfterValidator, BaseModel, ConfigDict, model_validator
from bson import ObjectId
from datetime import date, datetime, timezone
from typing import Annotated, Literal
from enum import Enum
from pydantic_core import PydanticCustomError


#Pydantic doesn't know how to validate Mongos ObjectId 
#so we have to validate it ourselves
def _validate_object_id(v):
    if not ObjectId.is_valid(v):
        raise PydanticCustomError("invalid_object_id", "Invalid ObjectId")
    return str(v)

def _no_duplicates(v: list) -> list:
    if len(set(v)) != len(v):
        raise PydanticCustomError("duplicate_items", "duplicate items are not allowed")
    return v


def _as_utc(value: datetime) -> datetime:
    try:
        return value.astimezone(timezone.utc)
    except OverflowError as error:
        raise PydanticCustomError("datetime_utc_range", "datetime is out of range in UTC") from error


def _canonical_object_id(value: str) -> str:
    if not ObjectId.is_valid(value):
        raise PydanticCustomError("invalid_object_id", "Invalid ObjectId")
    return value.lower()


def _canonical_tag_ids(tags: list[str]) -> list[str]:
    # Different hex casing can refer to the same BSON ObjectId.
    normalized = [_canonical_object_id(tag) for tag in tags]
    if len(set(normalized)) != len(normalized):
        raise PydanticCustomError("duplicate_tag_ids", "duplicate tag IDs are not allowed")
    return normalized


def _validate_event_date(value: object) -> date:
    # Calendar dates carry no time or offset. Reject timestamps instead of truncating them.
    if type(value) is date:
        return value
    if isinstance(value, str):
        try:
            parsed = date.fromisoformat(value)
        except ValueError:
            pass
        else:
            if parsed.isoformat() == value:
                return parsed
    raise PydanticCustomError("calendar_date", "expected a calendar date in YYYY-MM-DD format")

class TypesEnum(str, Enum):
    note = "note"
    file = "file"
    event = "event"
    form = "form"

class MimeTypesEnum(str, Enum):
    jpeg = "image/jpeg"
    png = "image/png"
    pdf = "application/pdf"
    
class RepetitionTypesEnum(str, Enum):
    daily = "daily"
    weekly = "weekly"
    monthly = "monthly"
    yearly = "yearly"
    
class WeekdayEnum(str, Enum):
    monday = "mo"
    tuesday = "tu"
    wednesday = "we"
    thursday = "th"
    friday = "fr"
    saturday = "sa"
    sunday = "su"

class QuestionInputTypeEnum(str, Enum):
    single_choice = "single_choice"
    multiple_choice = "multiple_choice"
    true_false = "true_false"

PyObjectId = Annotated[str, BeforeValidator(_validate_object_id)]
CanonicalObjectId = Annotated[PyObjectId, AfterValidator(_canonical_object_id)]
UTCDateTime = Annotated[AwareDatetime, AfterValidator(_as_utc)]
Username = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_.-]{3,50}$")]
BCRYPT_MAX_BYTES = 72


def password_fits_bcrypt(value: str) -> bool:
    try:
        return len(value.encode("utf-8")) <= BCRYPT_MAX_BYTES
    except UnicodeEncodeError:
        return False


def _validate_new_password(value: str) -> str:
    if not password_fits_bcrypt(value):
        raise PydanticCustomError("password_bytes", "Password must be valid UTF-8 and at most {limit} bytes", {"limit": BCRYPT_MAX_BYTES})
    return value


Password = Annotated[str, StringConstraints(min_length=8), AfterValidator(_validate_new_password)]
Tag = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=50)]
HexColor = Annotated[str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$")]
Title = Annotated[str, StringConstraints(min_length=1, max_length=150)]
FileName = Annotated[str, StringConstraints(min_length=1, max_length=255)]
Interval = Annotated[int, Field(strict=True, ge=1, le=365)]
Description = Annotated[str, StringConstraints(min_length=1, max_length=600)]
QuestionTitle = Annotated[str, StringConstraints(min_length=1, max_length=300)]
TimeToFinish = Annotated[int, Field(strict=True, ge=1, le=36000)]
Score = Annotated[float, Field(ge=0, le=100)]

MAX_FORM_QUESTIONS = 500
MAX_FORM_OPTIONS = 10
MAX_BSON_INT32 = 2**31 - 1
MAX_BSON_INT64 = 2**63 - 1
FormEntryId = Annotated[int, Field(strict=True, ge=1, le=MAX_BSON_INT32)]
QuestionsVersion = Annotated[int, Field(strict=True, ge=1, le=MAX_BSON_INT32)]
ResultsRevision = Annotated[int, Field(strict=True, ge=0, le=MAX_BSON_INT64)]
OptionIds = Annotated[
    list[FormEntryId],
    Field(max_length=MAX_FORM_OPTIONS),
    AfterValidator(_no_duplicates),
]


EventDate = Annotated[date, BeforeValidator(_validate_event_date)]
MAX_EVENT_EXCEPTIONS = 300
Exceptions = Annotated[
    list[EventDate],
    AfterValidator(_no_duplicates),
    Field(max_length=MAX_EVENT_EXCEPTIONS),
]
Reminders = Annotated[
    list[Annotated[int, Field(strict=True, ge=0, le=40320)]],
    AfterValidator(_no_duplicates),
    Field(max_length=5),
]
TargetDays = Annotated[
    list[WeekdayEnum],
    AfterValidator(_no_duplicates),
    Field(max_length=7),
]
MAX_TAGS_PER_ITEM = 100
TagIdInput = Annotated[list[PyObjectId], Field(max_length=MAX_TAGS_PER_ITEM)]

Tags = Annotated[
    list[PyObjectId],
    AfterValidator(_no_duplicates),
    Field(default_factory=list, max_length=MAX_TAGS_PER_ITEM),
]
CanonicalTags = Annotated[Tags, AfterValidator(_canonical_tag_ids)]
TagMatch = Literal["none", "any", "all", "exact"]


class UpdateModel(BaseModel):
    model_config = ConfigDict(extra="forbid")
    
    @model_validator(mode="after")
    def not_empty(self):
        if not self.model_fields_set:
            raise PydanticCustomError("changes_required", "at least one field must be provided")
        return self
    
class Token(BaseModel):
    access_token: str
    token_type: str = "bearer"

class TokenData(BaseModel):
    username: str | None = None

class TableItem(BaseModel):
    id: PyObjectId
    type: TypesEnum
    title: Title
    tags: Tags
    created_at: AwareDatetime
    updated_at: AwareDatetime
    description: str | None = None
    
class PaginatedItems(BaseModel):
    items: list[TableItem]
    next_cursor: str | None = None
    has_more: bool
