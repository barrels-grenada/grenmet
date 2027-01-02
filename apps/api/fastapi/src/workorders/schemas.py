"""Work order request bodies and public views."""

import uuid
from datetime import UTC, date, datetime
from enum import Enum
from typing import Annotated, Literal, Self

from pydantic import AfterValidator, ConfigDict, Field, field_validator, model_validator

from src.models import ApiError, BaseModel, UtcDateTime

from .dates import WorkOrderPeriod
from .models import WorkOrderPriority, WorkOrderStatus, WorkOrderStep

Reference = Annotated[str, Field(min_length=1, max_length=100)]
Label = Annotated[str, Field(min_length=1, max_length=200)]


def storable(value: str) -> str:
    """PostgreSQL text cannot hold NUL: refuse it here instead of failing later."""
    if "\x00" in value:
        raise ValueError("Text cannot contain a NUL character")
    return value


SearchText = Annotated[str, AfterValidator(storable)]
Reason = Annotated[str, Field(min_length=1, max_length=500)]


def as_stored(value: datetime) -> datetime:
    """The naive UTC time of the column; a time without an offset is UTC already."""
    if value.tzinfo is None:
        return value
    try:
        return value.astimezone(UTC).replace(tzinfo=None)
    except OverflowError as exc:
        raise ValueError("Due time outside supported range") from exc


class WorkOrderInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    @field_validator("*")
    @classmethod
    def text_is_storable(cls, value: object) -> object:
        return storable(value) if isinstance(value, str) else value


class WorkOrderAssetCreate(WorkOrderInput):
    name: Label
    code: str = Field(
        min_length=1, max_length=24, pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]*$"
    )
    kind: Reference
    place: Label
    in_service: bool = True
    note: str | None = Field(default=None, max_length=2000)


class SetupUpdate(WorkOrderInput):
    version: int | None = Field(default=None, ge=1, le=2147483647)


class WorkOrderAssetUpdate(SetupUpdate):
    name: Label | None = None
    kind: Reference | None = None
    place: Label | None = None
    in_service: bool | None = None
    note: str | None = Field(default=None, max_length=2000)


class WorkOrderAssetPublic(WorkOrderAssetCreate):
    model_config = ConfigDict(extra="ignore")

    version: int
    id: str
    created_at: UtcDateTime


class WorkOrderCheckCreate(WorkOrderInput):
    label: Label
    required: bool = False


class WorkOrderTemplateCreate(WorkOrderInput):
    title: Label
    description: str = Field(default="", max_length=10000)
    priority: WorkOrderPriority = WorkOrderPriority.NORMAL
    category: Reference = "Maintenance"
    checks: list[WorkOrderCheckCreate] = Field(default_factory=list, max_length=100)


class WorkOrderTemplatePublic(WorkOrderTemplateCreate):
    id: str
    created_at: UtcDateTime


class WorkOrderScheduleCreate(WorkOrderInput):
    template_id: Reference
    asset_id: Reference | None = None
    place: Label | None = None
    every: int = Field(ge=1, le=1000)
    unit: WorkOrderPeriod
    first_due: date = Field(le=date(9900, 12, 31))

    @model_validator(mode="after")
    def has_target(self) -> Self:
        if not self.asset_id and not self.place:
            raise ValueError("Choose an asset or a place")
        return self


class WorkOrderScheduleUpdate(SetupUpdate):
    active: bool | None = None
    ended: Literal[True] | None = None
    template_id: Reference | None = None
    asset_id: Reference | None = None
    place: Label | None = None
    every: int | None = Field(default=None, ge=1, le=1000)
    unit: WorkOrderPeriod | None = None
    first_due: date | None = Field(default=None, le=date(9900, 12, 31))

    @model_validator(mode="after")
    def changes(self) -> Self:
        fields = self.model_fields_set - {"version"}
        if not fields:
            raise ValueError("Choose a schedule change")
        if any(getattr(self, name) is None for name in fields - {"asset_id"}):
            raise ValueError("Only the asset can be cleared")
        if self.ended and (self.active or fields - {"active", "ended"}):
            raise ValueError("End the schedule separately from other changes")
        return self


class WorkOrderSchedulePublic(WorkOrderScheduleCreate):
    model_config = ConfigDict(extra="ignore")

    version: int
    ended: bool
    id: str
    next_due: date
    active: bool
    created_at: UtcDateTime


class WorkOrderCreate(WorkOrderInput):
    title: Label
    description: str = Field(default="", max_length=10000)
    priority: WorkOrderPriority = WorkOrderPriority.NORMAL
    category: Reference = "Maintenance"
    place: Label
    place_kind: str | None = Field(default=None, min_length=1, max_length=60)
    place_id: Reference | None = None
    asset_id: Reference | None = None
    template_id: Reference | None = None
    due_at: UtcDateTime | None = None

    @model_validator(mode="after")
    def validate_details(self) -> Self:
        if (self.place_kind is None) != (self.place_id is None):
            raise ValueError("Supply both parts of a place reference")
        if self.due_at is not None:
            self.due_at = as_stored(self.due_at)
        return self


class WorkOrderVersion(WorkOrderInput):
    version: int = Field(ge=1, le=2147483647)


class PhoneTime(WorkOrderInput):
    """When it happened by the phone, for work done without signal. It counts unless it
    is in the future or before the step before it; then the server's time counts."""

    occurred_at: UtcDateTime | None = None

    @field_validator("occurred_at")
    @classmethod
    def as_utc(cls, value: datetime | None) -> datetime | None:
        return None if value is None else as_stored(value)


class WorkOrderMove(PhoneTime, WorkOrderVersion):
    """Start, resume or complete."""


class WorkOrderPause(PhoneTime, WorkOrderVersion):
    reason: Reason
    waiting_until: date | None = None


class WorkOrderReason(WorkOrderVersion):
    reason: Reason


class WorkOrderLineHide(WorkOrderInput):
    reason: Reason


class WorkOrderEdit(WorkOrderVersion):
    """A field left out stays as it is. Only the due time and the asset can be cleared.

    A new ``place`` clears the reference to a place record. ``checks``, or the checks of
    ``template_id``, are added after the ones the order has."""

    title: Label | None = None
    description: str | None = Field(default=None, max_length=10000)
    place: Label | None = None
    asset_id: Reference | None = None
    template_id: Reference | None = None
    checks: list[WorkOrderCheckCreate] | None = Field(
        default=None, min_length=1, max_length=100
    )
    priority: WorkOrderPriority | None = None
    due_at: UtcDateTime | None = None

    @model_validator(mode="after")
    def something_to_change(self) -> Self:
        fields = self.model_fields_set - {"version"}
        if not fields:
            raise ValueError("Give at least one field to change")
        if any(getattr(self, name) is None for name in fields - {"due_at", "asset_id"}):
            raise ValueError("Only the due time and the asset can be cleared")
        if self.checks and self.template_id:
            raise ValueError("Give checks or a template, not both")
        if self.due_at is not None:
            self.due_at = as_stored(self.due_at)
        return self


class WorkOrderAssignment(WorkOrderVersion):
    assigned_to: uuid.UUID | None = None
    team: Reference | None = None

    @model_validator(mode="after")
    def one_assignee(self) -> Self:
        if (self.assigned_to is None) == (self.team is None):
            raise ValueError("Choose one member or one team")
        return self


# A tick needs no version either: setting what is set already changes nothing.
class WorkOrderCheckUpdate(PhoneTime):
    done: bool
    opening: int | None = Field(
        default=None,
        ge=1,
        description="`opening` of the order as the page showed it. A tick made before "
        "the order was opened again is refused with 409, whatever the clock of the "
        "phone says",
    )


# Lines are only added, so they need no version of the order.
class WorkOrderCommentCreate(WorkOrderInput):
    text: str = Field(min_length=1, max_length=5000)


class WorkOrderPhotoCreate(WorkOrderInput):
    file_id: uuid.UUID


class WorkOrderLineCreate(WorkOrderInput):
    minutes: int | None = Field(default=None, ge=1, le=1000000)
    part: Label | None = None
    quantity: int | None = Field(default=None, ge=1, le=1000000)

    @model_validator(mode="after")
    def time_or_parts(self) -> Self:
        if (self.part is None) != (self.quantity is None) or (self.minutes is None) == (
            self.part is None
        ):
            raise ValueError("Supply minutes or a part with its quantity")
        return self


class WorkOrderPublic(WorkOrderCreate):
    id: str
    created_at: UtcDateTime
    number: str
    requested_by: uuid.UUID | None
    requested_by_name: str | None = None
    assigned_to: uuid.UUID | None
    assigned_to_name: str | None = None
    team: str | None
    waiting_reason: str | None
    waiting_until: date | None
    waiting_since: UtcDateTime | None
    started_at: UtcDateTime | None
    latitude: float | None
    longitude: float | None
    completed_by: uuid.UUID | None
    completed_by_name: str | None = None
    completed_at: UtcDateTime | None
    closed_by: uuid.UUID | None
    closed_by_name: str | None = None
    closed_at: UtcDateTime | None
    cancel_reason: str | None
    status: WorkOrderStatus
    version: int
    source_kind: str | None
    source_id: str | None
    schedule_id: str | None
    scheduled_for: date | None


class WorkOrderCheckPublic(WorkOrderCheckCreate):
    id: str
    position: int
    done_by: uuid.UUID | None
    done_by_name: str | None = None
    done_at: UtcDateTime | None
    done_recorded_at: UtcDateTime | None = Field(
        description="When the server wrote the tick down"
    )


class WorkOrderLinePublic(BaseModel):
    id: str
    author_id: uuid.UUID | None = Field(
        description="Null for a photo that came with the request"
    )
    author_name: str | None = None
    created_at: UtcDateTime
    text: str | None
    minutes: int | None
    part: str | None
    quantity: int | None
    file_id: uuid.UUID | None
    from_source: bool = Field(
        default=False,
        description="A photo of the fault, copied from the module that asked. Without "
        "`file_id` it is on its way, or missing when `photo_missing` is true",
    )
    photo_missing: bool
    returned: bool = Field(description="The reason done work was sent back")
    hidden_by: uuid.UUID | None
    hidden_by_name: str | None = None
    hidden_at: UtcDateTime | None = Field(
        description="Set when a manager hid the line; its content is then empty"
    )
    hidden_reason: str | None


class WorkOrderAssigneePublic(BaseModel):
    user_id: uuid.UUID
    name: str | None


class WorkOrderCloseRefusal(ApiError):
    """``code`` is set when the person who completed the work tries to confirm it."""

    code: Literal["completed_by_you"] | None = None


class WorkOrderSort(str, Enum):
    CREATED = "created"
    DUE = "due"
    PRIORITY = "priority"


class WorkOrderEventPublic(BaseModel):
    at: UtcDateTime = Field(description="The time that counts")
    recorded_at: UtcDateTime = Field(description="When the server wrote it down")
    occurred_at: UtcDateTime | None = Field(
        description="What the phone said, if it did"
    )
    by: uuid.UUID | None
    by_name: str | None
    what: WorkOrderStep
    reason: str | None


class WorkOrderStatusCounts(BaseModel):
    open: int = 0
    assigned: int = 0
    in_progress: int = 0
    waiting: int = 0
    done: int = 0
    closed: int = 0
    cancelled: int = 0


class WorkOrderAgeCounts(BaseModel):
    """Outstanding orders by whole days since they were opened."""

    days_0_to_7: int
    days_8_to_30: int
    over_30_days: int


class WorkOrderSummary(BaseModel):
    by_status: WorkOrderStatusCounts
    late: int
    unassigned: int = Field(description="Outstanding, with no person and no team")
    to_check: int = Field(description="Done, waiting to be closed")
    age: WorkOrderAgeCounts


class WorkOrderMe(BaseModel):
    user_id: uuid.UUID
    can: list[str] = Field(description="The permission keys of this product you hold")


class WorkOrderDetail(WorkOrderPublic):
    opening: int = Field(
        description="1, and one more each time the order is opened again, which clears "
        "the checklist"
    )
    checks: list[WorkOrderCheckPublic]
    lines: list[WorkOrderLinePublic]
    history: list[WorkOrderEventPublic]
