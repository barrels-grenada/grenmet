"""The fleet API uses local dates and UTC timestamps."""

from datetime import UTC, date, datetime
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import (
    AfterValidator,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)
from pydantic.json_schema import SkipJsonSchema

from src.models import BaseModel, UtcDateTime

type KeyStatus = Literal["in", "out", "lost", "retired"]
type VehicleStatus = Literal["in_service", "blocked", "retired"]
type Kind = Literal[
    "car",
    "van",
    "bus",
    "motorcycle",
    "truck",
    "tractor",
    "fire_vehicle",
    "trailer",
    "other",
]
type Drive = Literal["yes", "check_first", "no"]
type DriveReason = Literal[
    "blocked",
    "retired",
    "licence_ended",
    "insurance_ended",
    "not_checked_today",
    "failed_today",
]
type Result = Literal["passed", "faults", "failed"]

Number = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)
]
Label = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)
]
Note = Annotated[str, StringConstraints(pattern=r"\S", max_length=2000)]


def naive(value: datetime) -> datetime:
    return value.astimezone(UTC).replace(tzinfo=None) if value.tzinfo else value


Timestamp = Annotated[UtcDateTime, AfterValidator(naive)]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Public(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class Phone(Input):
    client_key: UUID
    client_time: Timestamp


class Reason(Input):
    reason: Note


class PhoneReason(Phone):
    reason: Note


class KeyStep(Phone):
    note: Note | None = None


class Issue(KeyStep):
    holder_user_id: UUID | None = None
    holder_name: Label | None = None
    holder_company: Label | None = None
    due_back_at: Timestamp | None = None

    @model_validator(mode="after")
    def one_holder(self) -> Self:
        member = self.holder_user_id is not None
        if member == (self.holder_name is not None) or member == (
            self.holder_company is not None
        ):
            raise ValueError("Choose a member or give both a name and a company")
        return self


class KeyChange(Input):
    opens: Note | None = None
    note: Note | None = None
    vehicle_id: UUID | None = None


class KeyCreate(KeyChange):
    number: Number


class Holder(Public):
    holder_user_id: UUID | None
    holder_name: str | None
    holder_company: str | None


class KeyPublic(Holder):
    id: UUID
    number: str
    opens: str | None
    note: str | None
    vehicle_id: UUID | None
    status: KeyStatus
    out_since: UtcDateTime | None
    due_back_at: UtcDateTime | None
    signed_out_by: UUID | None
    with_tenant: bool
    left: bool
    overdue: bool


class KeyEventPublic(Holder):
    id: UUID
    key_id: UUID
    action: Literal[
        "signed_out",
        "handed_over",
        "taken_back",
        "reported_lost",
        "found",
        "changed",
        "retired",
    ]
    recorded_at: UtcDateTime
    recorded_by: UUID
    client_time: UtcDateTime | None
    client_key: UUID | None
    holder_removed_at: UtcDateTime | None
    note: str | None


class Dates(Input):
    service_due_on: date | None = None
    licence_until: date | None = None
    insurance_until: date | None = None


class VehicleCreate(Dates):
    number: Number
    name: Label
    kind: Kind
    registration: str | None = Field(default=None, max_length=80)
    home_place: Label
    asset_code: str | None = Field(default=None, max_length=100)


class VehicleChange(Dates):
    name: Label | SkipJsonSchema[None] = None
    home_place: Label | SkipJsonSchema[None] = None
    registration: str | None = Field(default=None, max_length=80)
    asset_code: str | None = Field(default=None, max_length=100)

    @field_validator("name", "home_place")
    @classmethod
    def required_when_supplied(cls, value: str | None) -> str:
        if value is None:
            raise ValueError("A vehicle needs a name and home place")
        return value


class VehiclePublic(Public):
    id: UUID
    number: str
    name: str
    kind: Kind
    registration: str | None
    home_place: str
    asset_code: str | None
    status: VehicleStatus
    blocked_reason: str | None
    blocked_at: UtcDateTime | None
    service_due_on: date | None
    licence_until: date | None
    insurance_until: date | None
    service_overdue: bool
    drive: Drive
    reasons: list[DriveReason]
    checked_by: UUID | None
    checked_at: UtcDateTime | None
    result: Result | None


class VehicleEventPublic(Public):
    id: UUID
    vehicle_id: UUID
    action: Literal["blocked", "released", "retired", "dates_changed", "changed"]
    reason: str | None
    date_field: str | None
    old_date: date | None
    new_date: date | None
    recorded_by: UUID
    recorded_at: UtcDateTime
    client_key: UUID | None
    client_time: UtcDateTime | None


class Point(BaseModel):
    key: str
    label: str
    safety: bool
    may_not_apply: bool


class CheckList(BaseModel):
    version: int
    points: list[Point]


class Answer(Input):
    key: str = Field(max_length=64)
    answer: Literal["ok", "fault", "not_applicable"]
    remark: Note | None = None


class CheckSend(Phone):
    list_version: int = Field(ge=1, le=2147483647)
    odometer_km: int | None = Field(default=None, ge=0, le=2147483647)
    odometer_corrected: bool = False
    note: Note | None = None
    answers: list[Answer] = Field(min_length=1, max_length=100)


class CheckPublic(Public):
    id: UUID
    vehicle_id: UUID
    client_key: UUID
    client_time: UtcDateTime
    checked_by: UUID
    received_at: UtcDateTime
    effective_at: UtcDateTime
    check_day: date | None
    list_version: int
    odometer_km: int | None
    odometer_corrected: bool
    note: str | None
    answers: list[Answer]
    result: Result


class Report(Phone):
    safety: bool
    note: Note


class Repair(Input):
    note: Note


class DefectReportPublic(Public):
    id: UUID
    vehicle_id: UUID
    safety: bool
    point: str | None
    reported_by: UUID
    reported_at: UtcDateTime
    note: str
    check_id: UUID | None
    client_key: UUID | None
    client_time: UtcDateTime | None


class DefectPublic(DefectReportPublic):
    status: Literal["open", "repaired"]
    repaired_by: UUID | None
    repaired_at: UtcDateTime | None
    repair_note: str | None
    request_id: UUID | None
    work_order_id: str | None
    work_order_number: str | None
    work_order_status: str
    work_order_version: int | None
    work_order_reason: str | None


class PlaceSearch(Input):
    opens: Note
