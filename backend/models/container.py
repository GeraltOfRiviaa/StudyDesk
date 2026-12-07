from enum import Enum
from typing import Annotated, Literal, Self

from bson import ObjectId
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, StringConstraints, model_validator

from models.types import CanonicalObjectId, CanonicalTags, TagMatch, Title, TypesEnum, UTCDateTime, UpdateModel


class ContainerView(str, Enum):
    table = "table"
    catalog = "catalog"
    single = "single"
    calendar = "calendar"


ContainerSort = Literal["updated_at", "created_at", "title", "tags"]
ContainerOrder = Literal["asc", "desc"]
ContainerQuery = Annotated[str, StringConstraints(max_length=150)]
Breakpoint = Literal["desktop", "tablet", "mobile"]
LayoutVersion = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]
LayoutPhase = Literal["temporary", "final"]

GRID_COLUMNS: dict[Breakpoint, int] = {"desktop": 8, "tablet": 4, "mobile": 2}
MIN_GRID_SIZE = {
    ContainerView.table: {"desktop": (3, 2), "tablet": (3, 2), "mobile": (2, 2)},
    ContainerView.catalog: {"desktop": (2, 2), "tablet": (2, 2), "mobile": (2, 2)},
    ContainerView.single: {"desktop": (1, 1), "tablet": (1, 1), "mobile": (1, 1)},
    ContainerView.calendar: {"desktop": (4, 4), "tablet": (4, 4), "mobile": (2, 4)},
}
MAX_CONTAINER_HEIGHT = 100
MAX_CONTAINERS_PER_USER = 30
# Leave enough rows to stack 30 containers at the maximum height.
MAX_GRID_ROWS = MAX_CONTAINERS_PER_USER * MAX_CONTAINER_HEIGHT
DEFAULT_SORT: ContainerSort = "updated_at"
DEFAULT_ORDER: ContainerOrder = "desc"


class ContainerLayout(BaseModel):
    model_config = ConfigDict(extra="forbid")

    x: int = Field(strict=True, ge=0)
    y: int = Field(strict=True, ge=0, description=f"The sum of y and h must not exceed {MAX_GRID_ROWS}.")
    w: int = Field(strict=True, ge=1)
    h: int = Field(strict=True, ge=1, le=MAX_CONTAINER_HEIGHT)

    def validate_at(self, breakpoint: Breakpoint, view: ContainerView, *, max_rows: int = MAX_GRID_ROWS) -> None:
        min_width, min_height = MIN_GRID_SIZE[view][breakpoint]
        if self.w < min_width or self.h < min_height:
            raise ValueError(f"{breakpoint} layout must be at least {min_width} x {min_height}")
        if view == ContainerView.single and (self.w > 2 or self.h > 2):
            raise ValueError(f"{breakpoint} single layout cannot exceed 2 x 2")
        columns = GRID_COLUMNS[breakpoint]
        if self.x + self.w > columns:
            raise ValueError(f"{breakpoint} layout must fit within {columns} columns")
        if self.y + self.h > max_rows:
            raise ValueError(f"{breakpoint} layout must fit within {max_rows} rows")


class ResponsiveContainerLayout(BaseModel):
    model_config = ConfigDict(extra="forbid")

    desktop: ContainerLayout
    tablet: ContainerLayout
    mobile: ContainerLayout

    def validate_for_view(self, view: ContainerView) -> None:
        for breakpoint in GRID_COLUMNS:
            getattr(self, breakpoint).validate_at(breakpoint, view)


class ResponsiveLayoutUpdate(UpdateModel):
    desktop: ContainerLayout = Field(default_factory=lambda: None)
    tablet: ContainerLayout = Field(default_factory=lambda: None)
    mobile: ContainerLayout = Field(default_factory=lambda: None)


class ContainerSettings(BaseModel):
    title: Title
    type: TypesEnum = Field(frozen=True)
    view: ContainerView = Field(frozen=True)
    filter_tags: CanonicalTags = Field(default_factory=list)
    filter_match: TagMatch | None = None
    filter_query: ContainerQuery = ""
    sort: ContainerSort = DEFAULT_SORT
    order: ContainerOrder = DEFAULT_ORDER
    item_id: CanonicalObjectId | None = None

    @model_validator(mode="after")
    def validate_configuration(self) -> Self:
        if self.type == TypesEnum.event:
            allowed_views = (ContainerView.single, ContainerView.calendar)
        else:
            allowed_views = (ContainerView.table, ContainerView.catalog, ContainerView.single)
        if self.view not in allowed_views:
            raise ValueError(f"{self.type.value} does not support the {self.view.value} view")

        if self.view == ContainerView.single:
            if self.filter_tags or self.filter_match is not None:
                raise ValueError("tag filtering is not available in single view")
        elif self.item_id is not None:
            raise ValueError("item_id is only available in single view")

        # Library uses null for no restriction and 'none' for untagged items only.
        if self.filter_tags and self.filter_match in (None, "none"):
            raise ValueError("filter_tags require filter_match to be any, all, or exact")
        if not self.filter_tags and self.filter_match in ("any", "all", "exact"):
            raise ValueError("filter_match requires at least one filter tag")

        if self.view in (ContainerView.single, ContainerView.calendar):
            if self.filter_query or self.sort != DEFAULT_SORT or self.order != DEFAULT_ORDER:
                raise ValueError(f"search and sort are not available in {self.view.value} view")

        return self


class ContainerBase(ContainerSettings):
    layout: ResponsiveContainerLayout

    @model_validator(mode="after")
    def validate_layout(self) -> Self:
        self.layout.validate_for_view(self.view)
        return self


def _default_filter_match(data: dict) -> TagMatch | None:
    # Pydantic passes earlier validated fields only when match is omitted.
    return "any" if data["filter_tags"] else None


class ContainerCreateRequest(ContainerSettings):
    model_config = ConfigDict(extra="forbid")

    filter_match: TagMatch | None = Field(default_factory=_default_filter_match)


class ContainerCreate(ContainerBase):
    model_config = ConfigDict(extra="forbid")

    filter_match: TagMatch | None = Field(default_factory=_default_filter_match)


class ContainerPublic(ContainerBase):
    # Project DB model instances through these fields so their owner ID stays private.
    model_config = ConfigDict(revalidate_instances="subclass-instances")

    id: CanonicalObjectId = Field(validation_alias=AliasChoices("_id", "id"))
    created_at: UTCDateTime
    updated_at: UTCDateTime


class ContainerDB(ContainerPublic):
    id: CanonicalObjectId = Field(validation_alias=AliasChoices("_id", "id"), serialization_alias="_id")
    user_id: CanonicalObjectId

    def to_mongo(self) -> dict:
        document = self.model_dump(by_alias=True)
        document["_id"] = ObjectId(self.id)
        document["user_id"] = ObjectId(self.user_id)
        document["type"] = self.type.value
        document["view"] = self.view.value
        document["filter_tags"] = [ObjectId(tag_id) for tag_id in self.filter_tags]
        if self.item_id is not None:
            document["item_id"] = ObjectId(self.item_id)
        return document


class ContainerSettingsUpdate(UpdateModel):
    # Defaults permit omission. Only match and item_id accept an explicit null.
    title: Title = Field(default_factory=lambda: None)
    filter_tags: CanonicalTags = Field(default_factory=lambda: None)
    filter_match: TagMatch | None = None
    filter_query: ContainerQuery = Field(default_factory=lambda: None)
    sort: ContainerSort = Field(default_factory=lambda: None)
    order: ContainerOrder = Field(default_factory=lambda: None)
    item_id: CanonicalObjectId | None = None


class ContainerUpdate(ContainerSettingsUpdate):
    layout: ResponsiveLayoutUpdate = Field(default_factory=lambda: None)

    def apply_to(self, stored: ContainerDB) -> ContainerDB:
        document = stored.model_dump()
        changes = self.model_dump(exclude_unset=True)
        if "layout" in changes:
            # Each supplied rectangle replaces just that breakpoint's saved rectangle.
            changes["layout"] = {**document["layout"], **changes["layout"]}
        return ContainerDB.model_validate({**document, **changes})


class ContainerLayoutChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: CanonicalObjectId
    layout: ResponsiveLayoutUpdate


class ContainerLayoutBatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_versions: dict[Breakpoint, LayoutVersion]
    items: list[ContainerLayoutChange] = Field(min_length=1, max_length=MAX_CONTAINERS_PER_USER)

    @model_validator(mode="after")
    def validate_targets(self) -> Self:
        if len({item.id for item in self.items}) != len(self.items):
            raise ValueError("container IDs must be distinct")
        breakpoints = {breakpoint for item in self.items for breakpoint in item.layout.model_fields_set}
        if self.expected_versions.keys() != breakpoints:
            raise ValueError("expected_versions must contain exactly the submitted breakpoints")
        return self


class ContainerLayoutVersions(BaseModel):
    desktop: LayoutVersion
    tablet: LayoutVersion
    mobile: LayoutVersion


class ContainerSnapshot(BaseModel):
    items: list[ContainerPublic]
    layout_versions: ContainerLayoutVersions


class ContainerDeleted(BaseModel):
    deleted: Literal[1]


class ContainerLayoutStep(BaseModel):
    id: CanonicalObjectId
    breakpoint: Breakpoint
    rectangle: ContainerLayout
    phase: LayoutPhase


class ContainerLayoutConflict(BaseModel):
    code: Literal["layout_stale", "layout_overlap", "layout_unplaceable"]
    message: str
    breakpoint: Breakpoint | None = None


class ContainerLayoutInterrupted(BaseModel):
    code: Literal["layout_interrupted"] = "layout_interrupted"
    message: str
    confirmed: list[ContainerLayoutStep]
    uncertain: ContainerLayoutStep | None = None
    pending_create_id: CanonicalObjectId | None = None
