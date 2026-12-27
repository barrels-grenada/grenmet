"""Request and response bodies of the aviationmet module (ADR-0025 schema names)."""

import re
import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Literal, Self

from pydantic import AfterValidator, Field, field_validator, model_validator

from src.models import BaseModel, UtcDateTime

from .models import (
    Phenomenon,
    TransmissionAction,
    TransmissionChannel,
    TransmissionResult,
    Trend,
    WarningKind,
    WarningStatus,
)
from .taf_schedule import TafIssueTime

#: Annex 3: a warning is valid for at most the period the local agreement sets;
#: 24 hours is the outer limit this module accepts.
MAX_VALIDITY = timedelta(hours=24)
#: How far ahead of now a validity period may start. Annex 3 sets no figure; this
#: is a conservative local limit, a question for GMS (see the PR).
MAX_LEAD = timedelta(hours=24)
#: How far in the past a new or edited warning's validity may have started: enough
#: for the time it takes to write one, not for back-dating.
PAST_TOLERANCE = timedelta(minutes=10)
_ICAO = re.compile(r"^[A-Z]{4}$")
#: Free text goes into the message sent over AFTN: letters, digits, space and the
#: punctuation Annex 10 permits, except ``=`` (the WMO end-of-report sign). No line breaks or control characters.
_AFTN_TEXT = re.compile(r"[A-Za-z0-9 \-?:().,'/+]*")
_RUNWAY = re.compile(r"[0-9]{2}[LRClrc]?(/[0-9]{2}[LRClrc]?)?")
#: AFTN message start and end codes, which would end or open a message early.
_AFTN_CODES = ("NNNN", "ZCZC")


def aftn_text(value: str | None, name: str) -> str | None:
    """Free text that goes into the message sent: the AFTN set, no start or end codes."""
    if value is None:
        return None
    if not _AFTN_TEXT.fullmatch(value):
        raise ValueError(
            f"{name} use letters, digits, spaces and - ? : ( ) . , ' / + only"
        )
    if any(code in value.upper() for code in _AFTN_CODES):
        raise ValueError(f"{name} cannot contain NNNN or ZCZC")
    return value


def zoned(value: datetime) -> datetime:
    """A time that can be told in UTC: it has a zone, and it is not in the first or last
    hours of the calendar with a zone that puts it outside."""
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("Times need a time zone, for example a trailing Z")
    try:
        value.astimezone(UTC)
    except OverflowError as exc:
        raise ValueError("That time is outside the calendar in UTC") from exc
    return value


class WarningFields(BaseModel):
    """What a person writes into a warning; the same fields on create."""

    kind: WarningKind
    aerodrome: str = Field(min_length=4, max_length=4, description="ICAO indicator")
    phenomenon: Phenomenon
    observed: bool = False
    trend: Trend = Trend.NO_CHANGE
    wind_speed_kt: int | None = Field(default=None, ge=0, le=250)
    gust_kt: int | None = Field(default=None, ge=0, le=250)
    wind_direction_deg: int | None = Field(default=None, ge=0, le=360)
    runway: str | None = Field(
        default=None,
        min_length=1,
        max_length=10,
        description="Runway designator such as 10, 28L or 10/28; stored upper case",
    )
    remarks: str | None = Field(default=None, max_length=300)
    valid_from: UtcDateTime
    valid_to: UtcDateTime

    @field_validator("remarks")
    @classmethod
    def _remarks(cls, value: str | None) -> str | None:
        return aftn_text(value, "Remarks")

    @field_validator("runway")
    @classmethod
    def _runway(cls, value: str | None) -> str | None:
        if value is not None and not _RUNWAY.fullmatch(value):
            raise ValueError("A runway is a designator such as 10, 28L or 10/28")
        return value.upper() if value is not None else None

    @field_validator("aerodrome")
    @classmethod
    def _icao(cls, value: str) -> str:
        value = value.strip().upper()
        if not _ICAO.match(value):
            raise ValueError("The aerodrome is a four-letter ICAO indicator")
        return value

    _zoned = field_validator("valid_from", "valid_to")(zoned)

    @model_validator(mode="after")
    def _consistent(self) -> WarningFields:
        if (self.kind is WarningKind.WIND_SHEAR) != (
            self.phenomenon is Phenomenon.WIND_SHEAR
        ):
            raise ValueError("Only a wind-shear warning is about wind shear")
        if self.valid_to <= self.valid_from:
            raise ValueError("valid_to must be after valid_from")
        if self.valid_to - self.valid_from > MAX_VALIDITY:
            raise ValueError("A warning is valid for at most 24 hours")
        if self.wind_direction_deg is not None and self.wind_speed_kt is None:
            raise ValueError("A wind direction needs a wind speed")
        if (
            self.gust_kt is not None
            and self.wind_speed_kt is not None
            and self.gust_kt < self.wind_speed_kt
        ):
            raise ValueError("A gust cannot be lighter than the mean wind")
        return self


class WarningCreate(WarningFields):
    pass


class WarningUpdate(WarningFields):
    """A draft is edited by sending it whole again."""


class WarningCheck(BaseModel):
    """The check names the revision the checker read; an edit since is a 409."""

    revision: int = Field(ge=1)


class WarningCancel(BaseModel):
    reason: str | None = Field(default=None, max_length=300)

    @field_validator("reason")
    @classmethod
    def _reason(cls, value: str | None) -> str | None:
        return aftn_text(value, "A reason")


class TransmissionPublic(BaseModel):
    id: str
    action: TransmissionAction
    channel: TransmissionChannel
    sent_at: UtcDateTime
    result: TransmissionResult
    detail: str | None


#: What the name beside the id of a person is.
SIGNER = "First and last name from the staff account; null when there is none."


class WarningPublic(BaseModel):
    id: str
    kind: WarningKind
    aerodrome: str
    phenomenon: Phenomenon
    observed: bool
    trend: Trend
    wind_speed_kt: int | None
    gust_kt: int | None
    wind_direction_deg: int | None
    runway: str | None
    remarks: str | None
    valid_from: UtcDateTime
    valid_to: UtcDateTime
    status: WarningStatus
    #: The issued warning this one amends (an amendment draft or its issue).
    supersedes_id: str | None
    revision: int
    sequence: int | None
    #: The text form: as issued once issued, otherwise how it would read now.
    text: str
    cancel_text: str | None
    drafted_by: uuid.UUID
    drafted_by_name: str | None = Field(description=SIGNER)
    checked_by: uuid.UUID | None
    checked_by_name: str | None = Field(description=SIGNER)
    checked_at: UtcDateTime | None
    issued_by: uuid.UUID | None
    issued_by_name: str | None = Field(description=SIGNER)
    issued_at: UtcDateTime | None
    cancelled_by: uuid.UUID | None
    cancelled_by_name: str | None = Field(description=SIGNER)
    cancelled_at: UtcDateTime | None
    cancel_reason: str | None
    created_at: UtcDateTime


class WarningDetail(WarningPublic):
    transmissions: list[TransmissionPublic]


class WarningPage(BaseModel):
    data: list[WarningPublic]
    count: int
    page: int
    size: int
    total_pages: int


class AviationAccess(BaseModel):
    """The ``aviationmet.*`` keys the caller holds in the organisation (sorted)."""

    permission_keys: list[str] = Field(description="Effective aviationmet.* keys.")


_CLOCK = r"^([01][0-9]|2[0-3]):[0-5][0-9]$"
_YEAR_DAY = r"^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$"
#: Outlooks closer than this could not be told apart by their time of issue.
_OUTLOOKS_APART = 6 * 60


class ShiftDuty(BaseModel):
    """A forecast that a Met Office shift owes every day. Times are Grenada time."""

    kind: Literal["morning", "midday", "evening", "marine-forecast", "outlook"]
    shift: Literal["morning", "evening", "night"]
    time: str = Field(pattern=_CLOCK, description="When it is due, `HH:MM`.")
    grace_minutes: int = Field(
        default=15, ge=0, le=180, description="Minutes after it before it is late."
    )
    season_from: str | None = Field(
        default=None,
        pattern=_YEAR_DAY,
        description="First day of the year it is owed, `MM-DD`; null for all year.",
    )
    season_to: str | None = Field(default=None, pattern=_YEAR_DAY)

    @model_validator(mode="after")
    def _whole_season(self) -> Self:
        if (self.season_from is None) != (self.season_to is None):
            raise ValueError("A season needs a first and a last day")
        for day in filter(None, (self.season_from, self.season_to)):
            # 2000 is a leap year: 29 February is a day, 31 April is not.
            date.fromisoformat(f"2000-{day}")
        return self


def _tell_apart(duties: list[ShiftDuty]) -> list[ShiftDuty]:
    """The page finds what was issued by its kind and day, an outlook by its hour."""
    others = [duty.kind for duty in duties if duty.kind != "outlook"]
    if len(set(others)) < len(others):
        raise ValueError("Each forecast is owed once a day; only outlooks repeat")
    outlooks = sorted(
        int(duty.time[:2]) * 60 + int(duty.time[3:])
        for duty in duties
        if duty.kind == "outlook"
    )
    after = [*outlooks[1:], *(at + 24 * 60 for at in outlooks[:1])]
    if any(
        later - at < _OUTLOOKS_APART for at, later in zip(outlooks, after, strict=True)
    ):
        raise ValueError("Outlooks are at least six hours apart")
    return duties


ShiftDuties = Annotated[
    list[ShiftDuty], Field(max_length=20), AfterValidator(_tell_apart)
]


class AviationSettingsPublic(BaseModel):
    """The organisation's aviation met settings."""

    require_second_person: bool = Field(
        description=(
            "When true, a drafter cannot check their own work and a checker cannot "
            "issue it. Off by default: a second person may review but is not required."
        )
    )
    taf_issue_time: TafIssueTime = Field(
        description=(
            "When routine TAFs go out before their validity. While `undecided`, they "
            "are accepted from two hours before and are not late until one hour before."
        )
    )
    shift_duties: list[ShiftDuty] | None = Field(
        description=(
            "The forecasts each Met Office shift owes. Null until they are changed: "
            "the usual ones count."
        )
    )
    updated_by: uuid.UUID | None = Field(description="Who last changed the setting.")
    updated_at: UtcDateTime | None = Field(description="When it was last changed.")


class AviationSettingsUpdate(BaseModel):
    """What is left out stays as it is."""

    require_second_person: bool | None = None
    taf_issue_time: TafIssueTime | None = None
    shift_duties: ShiftDuties | None = Field(
        default=None, description="Null goes back to the usual ones."
    )
    shift_duties_before: ShiftDuties | None = Field(
        default=None,
        description=(
            "With `shift_duties`: what the writer saw, null for the usual ones. When "
            "it is given and somebody changed the list meanwhile, the answer is a 409."
        ),
    )

    @model_validator(mode="after")
    def _changes_something(self) -> Self:
        if (
            self.require_second_person is None
            and self.taf_issue_time is None
            and "shift_duties" not in self.model_fields_set
        ):
            raise ValueError("Say which setting to change")
        return self
