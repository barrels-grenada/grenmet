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

from src.models import BaseModel, TextInput, UtcDateTime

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
type ReleaseStop = Literal["open_fault", "unfinished_order", "own_repair"]

Number = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)
]
Label = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)
]
Note = Annotated[str, StringConstraints(pattern=r"\S", max_length=2000)]


def naive(value: datetime) -> datetime:
    try:
        return value.astimezone(UTC).replace(tzinfo=None) if value.tzinfo else value
    except OverflowError as exc:
        raise ValueError(
            "This time cannot be right. Check the clock of the phone."
        ) from exc


def phone_time(value: datetime) -> datetime:
    if not 2020 <= value.year <= 2100:
        raise ValueError(
            "The clock of the phone is wrong. Set date and time, then send again."
        )
    return value


Timestamp = Annotated[UtcDateTime, AfterValidator(naive)]


ClientTime = Annotated[Timestamp, AfterValidator(phone_time)]


class Input(TextInput):
    model_config = ConfigDict(extra="forbid")


class Public(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class Phone(Input):
    client_key: UUID
    client_time: ClientTime


class OfferReply(Input):
    loan_id: UUID
    #: ``offer_id`` of the key as the page showed it: the same loan can be offered to
    #: the same person twice, and an old answer is about the old offer.
    offer_id: UUID
    client_key: UUID
    client_time: ClientTime | None = None


class Reason(Input):
    reason: Note


class PhoneReason(Phone):
    reason: Note


class Loss(PhoneReason):
    loan_id: UUID | None = None
    custody_id: UUID | None = Field(
        default=None,
        description="As the key showed it, including in storage. Null before its first recorded move.",
    )

    @model_validator(mode="after")
    def identifies_loan_or_custody(self) -> Self:
        if not {"loan_id", "custody_id"} & self.model_fields_set:
            raise ValueError("Send the loan or custody shown for this key.")
        return self


class Release(Phone):
    block_id: UUID


class KeyStep(Phone):
    note: Note | None = None


class Custody(KeyStep):
    custody_id: UUID | None = Field(
        default=None,
        description="As the key showed it. After any later move of the key the answer is 409.",
    )


class TakeBack(Custody):
    loan_id: UUID
    custody_id: UUID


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
            raise ValueError(
                "Choose a colleague, or give the name and the company of a contractor."
            )
        return self


class HandOver(Issue):
    loan_id: UUID | None = None
    custody_id: UUID | None = Field(
        default=None, description="Required for a direct handover at the desk."
    )


class KeyDetails(Input):
    opens: Note | None = None
    note: Note | None = None
    vehicle_id: UUID | None = None


class KeySeen(Input):
    opens: str | None = Field(default=None, max_length=2000)
    note: str | None = Field(default=None, max_length=2000)
    vehicle_id: UUID | None = None


def names_what_it_changes(change: Input, seen: Input) -> None:
    if change.model_fields_set - {"seen"} - seen.model_fields_set:
        raise ValueError("Name in seen what the page showed of every field you change.")


class KeyChange(KeyDetails):
    seen: KeySeen | None = Field(
        default=None,
        description="What the page showed of the fields you change. 409 when one of them changed since.",
    )

    @model_validator(mode="after")
    def seen_covers(self) -> Self:
        if self.seen is not None:
            names_what_it_changes(self, self.seen)
        return self


class KeyCreate(KeyDetails):
    number: Number


class FleetMe(BaseModel):
    user_id: UUID
    can: list[str]


class Colleague(BaseModel):
    user_id: UUID
    name: str | None


#: Beside an account id. Lists and reads fill it; the answer to a step leaves it empty.
Name = Annotated[
    str | None,
    Field(description="Filled when reading. Null when the account shows no name."),
]


class Holder(Public):
    holder_user_id: UUID | None
    holder_member_name: Name = None
    holder_name: str | None
    holder_company: str | None


class KeyPublic(Holder):
    id: UUID
    number: str
    opens: str | None
    note: str | None
    vehicle_id: UUID | None
    status: KeyStatus
    loan_id: UUID | None
    custody_id: UUID | None = Field(
        description="The move that brought the key where it is; null in storage. The next step sends it back."
    )
    offered_to: UUID | None
    offered_to_name: Name = None
    offered_at: UtcDateTime | None
    offer_id: UUID | None
    offered_to_me: bool
    out_since: UtcDateTime | None
    due_back_at: UtcDateTime | None
    signed_out_by: UUID | None
    signed_out_by_name: Name = None
    with_tenant: bool
    left: bool
    overdue: bool


class KeyHistoryEventPublic(Public):
    holder_user_id: UUID | None
    loan_id: UUID | None
    offered_to: UUID | None
    id: UUID
    key_id: UUID
    action: Literal[
        "signed_out",
        "offered",
        "declined",
        "withdrawn",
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


class KeyEventPublic(KeyHistoryEventPublic, Holder):
    offered_to_name: Name = None
    recorded_by_name: Name = None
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


class VehicleSeen(Dates):
    name: str | None = Field(default=None, max_length=160)
    home_place: str | None = Field(default=None, max_length=160)
    registration: str | None = Field(default=None, max_length=80)
    asset_code: str | None = Field(default=None, max_length=100)


class VehicleChange(Dates):
    name: Label | SkipJsonSchema[None] = None
    home_place: Label | SkipJsonSchema[None] = None
    registration: str | None = Field(default=None, max_length=80)
    asset_code: str | None = Field(default=None, max_length=100)
    seen: VehicleSeen | None = Field(
        default=None,
        description="What the page showed of the fields you change. 409 when one of them changed since.",
    )

    @model_validator(mode="after")
    def seen_covers(self) -> Self:
        if self.seen is not None:
            names_what_it_changes(self, self.seen)
        return self

    @field_validator("name", "home_place")
    @classmethod
    def required_when_supplied(cls, value: str | None) -> str:
        if value is None:
            raise ValueError("A vehicle needs a name and a home place. Fill in both.")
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
    block_id: UUID | None
    blocked_at: UtcDateTime | None
    release_id: UUID | None = Field(
        description="The last release of the vehicle. A check sends it back."
    )
    service_due_on: date | None
    licence_until: date | None
    insurance_until: date | None
    service_overdue: bool
    drive: Drive
    reasons: list[DriveReason]
    checked_by: UUID | None
    checked_by_name: Name = None
    checked_at: UtcDateTime | None
    result: Result | None
    release_stop: ReleaseStop | None = Field(
        default=None,
        description="What stops this person from releasing the vehicle now. Filled when one blocked vehicle is read by somebody who may release.",
    )


class VehicleEventPublic(Public):
    id: UUID
    vehicle_id: UUID
    action: Literal["blocked", "released", "retired", "dates_changed", "changed"]
    reason: str | None
    date_field: str | None
    old_date: date | None
    new_date: date | None
    text_field: str | None = Field(
        description="The changed detail. Null for a change recorded before this was kept."
    )
    old_text: str | None
    new_text: str | None
    recorded_by: UUID
    recorded_by_name: Name = None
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
    release_id: UUID | None = Field(
        default=None,
        description="The release_id the vehicle showed when the check was made. "
        "Omitted means no release was observed. The check stays in history and "
        "its faults are recorded, but it does not count against a later release.",
    )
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
    checked_by_name: Name = None
    received_at: UtcDateTime
    effective_at: UtcDateTime
    check_day: date | None
    release_id: UUID | None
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
    point_label: str | None = Field(
        description="The words of the point. Null for a fault reported by hand."
    )
    reported_by: UUID
    reported_by_name: Name = None
    reported_at: UtcDateTime
    note: str
    check_id: UUID | None
    client_key: UUID | None
    client_time: UtcDateTime | None


class DefectPublic(DefectReportPublic):
    status: Literal["open", "repaired"]
    repaired_by: UUID | None
    repaired_by_name: Name = None
    repaired_at: UtcDateTime | None
    repair_note: str | None
    request_id: UUID | None
    work_order_id: str | None
    work_order_number: str | None
    work_order_status: str
    work_order_version: int | None
    work_order_reason: str | None
    work_order_repaired_by: UUID | None
    work_order_repaired_by_name: Name = None
    work_order_repaired_at: UtcDateTime | None


class PlaceSearch(Input):
    opens: Note
