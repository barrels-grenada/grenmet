"""Request and response bodies for TAFs (#4101, ICAO Annex 3 section 6 and Appendix 5).

The forecast is structured: a base group and up to 12 change groups, each field
validated, so the text form is written from data and never typed free hand.
"""

import re
import uuid
from datetime import UTC, datetime, timedelta
from enum import Enum

from pydantic import Field, field_validator, model_validator

from src.iwxxm.aviation_rules import AviationIssue, is_weather
from src.iwxxm.taf_watch import WatchElement
from src.models import BaseModel, UtcDateTime

from .models import TafMessageType, TafStatus
from .schemas import SIGNER, aftn_text, zoned
from .taf_in_force import TafPlace

#: A TAF is valid for 6 to 30 hours (Annex 3 Appendix 5, local agreement).
MIN_VALIDITY = timedelta(hours=6)
MAX_VALIDITY = timedelta(hours=30)
MAX_WEATHER_CODES = 3
MAX_CHANGE_GROUPS = 12
#: Present weather as coded (``-TSRA``, ``+SHRA``, ``BR``, ``VCSH``): letters with
#: an optional intensity sign, never free text.
_WEATHER = re.compile(r"^[-+]?[A-Z]{2,8}$")


def _is_weather(code: str) -> bool:
    """A weather group of the coding rules, ``NSW``, or ``NSC``, for which a TAF has no
    other field. The page has the same rule (``WEATHER`` in gaa-admin's
    ``lib/aviationmet/taf.ts``)."""
    return code in {"NSW", "NSC"} or is_weather(code)


def hour_of(moment: datetime) -> datetime:
    """The hour a time lies in, UTC: a zone can be half an hour out."""
    if moment.tzinfo is not None:
        moment = moment.astimezone(UTC)
    return moment.replace(minute=0, second=0, microsecond=0)


class CloudAmount(str, Enum):
    FEW = "FEW"
    SCT = "SCT"
    BKN = "BKN"
    OVC = "OVC"


class CloudType(str, Enum):
    CB = "CB"
    TCU = "TCU"


class ChangeIndicator(str, Enum):
    BECMG = "BECMG"
    TEMPO = "TEMPO"
    FM = "FM"
    PROB30 = "PROB30"
    PROB40 = "PROB40"
    PROB30_TEMPO = "PROB30 TEMPO"
    PROB40_TEMPO = "PROB40 TEMPO"


def _hundreds(value: int | None) -> int | None:
    if value is not None and value % 100:
        raise ValueError("Cloud heights are in multiples of 100 ft")
    return value


class CloudLayer(BaseModel):
    amount: CloudAmount
    height_ft: int = Field(ge=0, le=100000, description="Base, in multiples of 100")
    cloud_type: CloudType | None = None

    _steps = field_validator("height_ft")(_hundreds)


class TafGroup(BaseModel):
    """Conditions: the base forecast, or what a change group says changes."""

    wind_direction_deg: int | None = Field(default=None, ge=0, le=360)
    wind_speed_kt: int | None = Field(default=None, ge=0, le=250)
    gust_kt: int | None = Field(default=None, ge=0, le=250)
    cavok: bool = False
    visibility_m: int | None = Field(default=None, ge=0, le=9999)
    weather: list[str] = Field(default_factory=list, max_length=MAX_WEATHER_CODES)
    clouds: list[CloudLayer] = Field(default_factory=list, max_length=4)
    vertical_visibility_ft: int | None = Field(
        default=None,
        ge=0,
        le=10000,
        description="Written VV, instead of cloud, when the sky cannot be seen; in "
        "multiples of 100",
    )

    _steps = field_validator("vertical_visibility_ft")(_hundreds)

    @field_validator("weather")
    @classmethod
    def _weather(cls, value: list[str]) -> list[str]:
        codes = [code.strip().upper() for code in value]
        if not all(_WEATHER.fullmatch(code) for code in codes):
            raise ValueError("Present weather is a coded group such as -TSRA or BR")
        return codes

    @model_validator(mode="after")
    def _consistent(self) -> TafGroup:
        if self.wind_direction_deg is not None and self.wind_speed_kt is None:
            raise ValueError("A wind direction needs a wind speed")
        if (
            self.gust_kt is not None
            and self.wind_speed_kt is not None
            and self.gust_kt < self.wind_speed_kt
        ):
            raise ValueError("A gust cannot be lighter than the mean wind")
        if self.cavok and (
            self.visibility_m is not None
            or self.weather
            or self.clouds
            or self.vertical_visibility_ft is not None
        ):
            raise ValueError("CAVOK excludes visibility, weather and cloud")
        if self.vertical_visibility_ft is not None and self.clouds:
            raise ValueError("Vertical visibility is given instead of cloud layers")
        return self


class TafChange(TafGroup):
    indicator: ChangeIndicator
    from_time: UtcDateTime
    to_time: UtcDateTime | None = None

    @field_validator("from_time", "to_time")
    @classmethod
    def _zoned(cls, value: datetime | None) -> datetime | None:
        return None if value is None else zoned(value)

    @model_validator(mode="after")
    def _times(self) -> TafChange:
        if self.indicator is ChangeIndicator.FM:
            if self.to_time is not None:
                raise ValueError("FM has a start time only")
        elif self.to_time is None or self.to_time <= self.from_time:
            raise ValueError("A change group needs an end time after its start")
        return self


class TafForecast(BaseModel):
    base: TafGroup
    changes: list[TafChange] = Field(default_factory=list, max_length=MAX_CHANGE_GROUPS)

    @model_validator(mode="after")
    def _base_complete(self) -> TafForecast:
        base = self.base
        if base.wind_speed_kt is None:
            raise ValueError("The base forecast needs a wind")
        if not base.cavok and base.visibility_m is None:
            raise ValueError("The base forecast needs a visibility or CAVOK")
        return self


class TafFields(BaseModel):
    """What the forecaster writes; the same fields on create and edit."""

    aerodrome: str = Field(min_length=4, max_length=4, description="ICAO indicator")
    valid_from: UtcDateTime
    valid_to: UtcDateTime
    forecast: TafForecast

    _zoned = field_validator("valid_from", "valid_to")(zoned)

    @field_validator("aerodrome")
    @classmethod
    def _icao(cls, value: str) -> str:
        value = value.strip().upper()
        if not re.fullmatch(r"[A-Z]{4}", value):
            raise ValueError("The aerodrome is a four-letter ICAO indicator")
        return value

    @model_validator(mode="after")
    def _consistent(self) -> TafFields:
        if self.valid_to - self.valid_from > MAX_VALIDITY:
            raise ValueError("A TAF is valid for at most 30 hours")
        for change in self.forecast.changes:
            begins, ends = self.valid_from, change.to_time or change.from_time
            if change.to_time is not None:
                # Its text gives hours only, so it may begin in the hour the TAF begins.
                begins = hour_of(begins)
                if (hour_of(change.from_time), hour_of(ends)) != (
                    change.from_time,
                    ends,
                ):
                    raise ValueError("TEMPO, BECMG and PROB times are whole hours")
            if not begins <= change.from_time < self.valid_to or ends > self.valid_to:
                raise ValueError("A change group must lie inside the TAF's validity")
        # Here and not on the group: a stored TAF must stay readable.
        for group in (self.forecast.base, *self.forecast.changes):
            if not all(_is_weather(code) for code in group.weather):
                raise ValueError("Present weather is a coded group such as -TSRA or BR")
            if group.gust_kt is not None and group.wind_speed_kt is None:
                # Its text would leave the gust out.
                raise ValueError("A gust needs a wind speed")
            if group.wind_speed_kt == 0 and (group.wind_direction_deg or group.gust_kt):
                # Its text would be 00000KT, without either.
                raise ValueError("A calm wind (0 kt) has no direction and no gust")
        return self


class TafCreate(TafFields):
    @model_validator(mode="after")
    def _full_period(self) -> TafCreate:
        # An amendment covers what remains of its TAF's period, so only a new
        # TAF has the 6-hour minimum.
        if self.valid_to - self.valid_from < MIN_VALIDITY:
            raise ValueError("A TAF is valid for 6 to 30 hours")
        return self


class TafUpdate(TafFields):
    """A draft is edited by sending it whole again."""


class TafCheck(BaseModel):
    """The check names the revision the checker read; an edit since is a 409."""

    revision: int = Field(ge=1)


class TafCancel(BaseModel):
    reason: str = Field(min_length=1, max_length=300)

    @field_validator("reason")
    @classmethod
    def _reason(cls, value: str) -> str:
        return aftn_text(value, "A reason") or ""


class TafAmend(TafCancel):
    amends_cancelled: bool = Field(
        default=False,
        description="True to amend a TAF that was cancelled: the amendment then takes "
        "the place of the cancellation. Without it that is refused (409), because the "
        "TAF may have been cancelled after it was read.",
    )


class TafDifference(BaseModel):
    """One element that is off by a limit at which ICAO amends a TAF."""

    element: WatchElement
    forecast: str
    observed: str


class TafReportCheck(BaseModel):
    """The TAF in force against the newest METAR or SPECI of the last 90 minutes."""

    #: Null when there is no such report since the TAF began.
    report: str | None
    observed_at: UtcDateTime | None
    differences: list[TafDifference]
    not_compared: list[WatchElement] = Field(
        description="Elements that the report or the TAF does not say enough about. The "
        "TAF agrees with the report only when this and `differences` are both empty."
    )


class TafPublic(BaseModel):
    id: str
    message_type: TafMessageType
    aerodrome: str
    valid_from: UtcDateTime
    valid_to: UtcDateTime
    forecast: TafForecast | None
    status: TafStatus
    supersedes_id: str | None
    reason: str | None
    delta: dict[str, list[str]] | None
    revision: int
    #: The text form: as issued once issued, otherwise how it would read now.
    text: str
    findings: list[AviationIssue] | None = Field(
        description="What the TAF coding rules say about the text. A `warning` is "
        "advice; an `error` stops the check and the issue where `stopped` is true. An "
        "empty list: nothing found. Null: not checked, because the TAF is no longer a "
        "draft or checked."
    )
    stopped: bool = Field(
        description="A draft or checked TAF with a coding error: the check and the issue "
        "refuse it (422) until the error is corrected. Its drafter can discard it, also "
        "after the check."
    )
    issue_from: UtcDateTime | None = Field(
        description="A draft or checked routine TAF cannot be issued before this time "
        "(422). Null: no such limit, as for an amendment."
    )
    report_check: TafReportCheck | None = Field(
        description="The TAF in force against the latest METAR or SPECI. Advice. Only "
        "on reads; null for every TAF that is not in force."
    )
    place: TafPlace | None = Field(
        description="Where the TAF stands at the time of this answer. `in_force`: the "
        "one in force at its aerodrome. `next`: issued, and in force when it begins. "
        "`replaced`: a later TAF counts instead. `cancelled`: its cancellation counts, "
        "and it can be amended. Null: none of these (a "
        "draft, a checked or ended TAF, a superseded one, a cancellation)."
    )
    drafted_by: uuid.UUID
    drafted_by_name: str | None = Field(description=SIGNER)
    checked_by: uuid.UUID | None
    checked_by_name: str | None = Field(description=SIGNER)
    checked_at: UtcDateTime | None
    issued_by: uuid.UUID | None
    issued_by_name: str | None = Field(description=SIGNER)
    issued_at: UtcDateTime | None
    lead_time_minutes: int | None
    created_at: UtcDateTime


class TafDetail(TafPublic):
    overtaken: bool = Field(
        description="A draft or checked amendment that can no longer be issued: the TAF "
        "it amends was replaced or cancelled, has ended, or a later one has begun. Its "
        "drafter can discard it, also after the check.",
    )
    changes_taken_in_at: UtcDateTime | None = Field(
        description="For an open amendment: BECMG and FM changes that were complete at "
        "this time went into its base forecast, and groups that an FM ended were left "
        "out, so the forecaster should check both. "
        "Null: neither happened, or the TAF is not an open amendment."
    )


class TafIwxxm(BaseModel):
    """The IWXXM 2025-2 document of an issued TAF, AMD or CNL, with its checks."""

    taf_id: str
    message_type: TafMessageType
    #: IWXXM schema version of ``xml``.
    version: str
    #: The IWXXM XML; null when the message could not be encoded.
    xml: str | None
    #: True when the XML passes the XSD and Schematron rules and no gap was found; false
    #: when it does not; null when the schema bundle is not installed on this server.
    valid: bool | None
    errors: list[str]
    note: str | None
    #: ``passed``, ``failed`` or ``not_run``.
    schematron: str


class TafNextWindow(BaseModel):
    """The next routine TAF: issue it from ``issue_from``, by ``issue_at``."""

    issue_from: UtcDateTime
    issue_at: UtcDateTime
    valid_from: UtcDateTime
    valid_to: UtcDateTime


class TafPage(BaseModel):
    data: list[TafPublic]
    count: int
    page: int
    size: int
    total_pages: int
