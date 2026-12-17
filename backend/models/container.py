from enum import Enum
from typing import Annotated, Literal, Self

from bson import ObjectId
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, StringConstraints, model_validator

from models.types import CanonicalObjectId, CanonicalTags, TagMatch, Title, TypesEnum, UTCDateTime, UpdateModel
from pydantic_core import PydanticCustomError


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

BREAKPOINTS: tuple[Breakpoint, ...] = ("desktop", "tablet", "mobile")
MAX_CONTAINER_HEIGHT = 900
MAX_CONTAINERS_PER_USER = 30
MAX_LAYOUT_EDGE = MAX_CONTAINERS_PER_USER * MAX_CONTAINER_HEIGHT
DEFAULT_SORT: ContainerSort = "updated_at"
DEFAULT_ORDER: ContainerOrder = "desc"


class ContainerLayout(BaseModel):
    model_config = ConfigDict(extra="forbid")

    x: int = Field(strict=True, ge=0, description=f"x + w must not exceed {MAX_LAYOUT_EDGE}.")
    y: int = Field(strict=True, ge=0, description=f"y + h must not exceed {MAX_LAYOUT_EDGE}.")
    w: int = Field(strict=True, ge=1)
    h: int = Field(strict=True, ge=1, le=MAX_CONTAINER_HEIGHT)

    @model_validator(mode="after")
    def validate_edges(self) -> Self:
        if self.x + self.w > MAX_LAYOUT_EDGE or self.y + self.h > MAX_LAYOUT_EDGE:
            raise PydanticCustomError("layout_edge_limit", "layout edges must not exceed {limit}", {"limit": MAX_LAYOUT_EDGE})
        return self


class ResponsiveContainerLayout(BaseModel):
    model_config = ConfigDict(extra="forbid")

    desktop: ContainerLayout
    tablet: ContainerLayout
    mobile: ContainerLayout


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
            raise PydanticCustomError("container_view_unsupported", f"{self.type.value} does not support the {self.view.value} view")

        if self.view == ContainerView.single:
            if self.filter_tags or self.filter_match is not None:
                raise PydanticCustomError("container_single_tag_filter", "tag filtering is not available in single view")
        elif self.item_id is not None:
            raise PydanticCustomError("container_item_requires_single", "item_id is only available in single view")

        # Library uses null for no restriction and 'none' for untagged items only.
        if self.filter_tags and self.filter_match in (None, "none"):
            raise PydanticCustomError("container_filter_match_required", "filter_tags require filter_match to be any, all, or exact")
        if not self.filter_tags and self.filter_match in ("any", "all", "exact"):
            raise PydanticCustomError("container_filter_tags_required", "filter_match requires at least one filter tag")

        if self.view in (ContainerView.single, ContainerView.calendar):
            if self.filter_query or self.sort != DEFAULT_SORT or self.order != DEFAULT_ORDER:
                raise PydanticCustomError("container_view_search_unsupported", f"search and sort are not available in {self.view.value} view")

        return self


class ContainerBase(ContainerSettings):
    layout: ResponsiveContainerLayout


def _default_filter_match(data: dict) -> TagMatch | None:
    # Pydantic passes earlier validated fields only when match is omitted.
    return "any" if data["filter_tags"] else None


class ContainerCreate(ContainerBase):
    model_config = ConfigDict(extra="forbid")

    filter_match: TagMatch | None = Field(default_factory=_default_filter_match)


class ContainerLayoutVersions(BaseModel):
    model_config = ConfigDict(extra="forbid")

    desktop: LayoutVersion
    tablet: LayoutVersion
    mobile: LayoutVersion


class ContainerCreateRequest(ContainerCreate):
    expected_versions: ContainerLayoutVersions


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
            raise PydanticCustomError("container_duplicate_ids", "container IDs must be distinct")
        breakpoints = {breakpoint for item in self.items for breakpoint in item.layout.model_fields_set}
        if self.expected_versions.keys() != breakpoints:
            raise PydanticCustomError("container_layout_versions", "expected_versions must contain exactly the submitted breakpoints")
        return self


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
