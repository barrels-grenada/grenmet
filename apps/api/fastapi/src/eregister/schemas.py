from datetime import UTC, datetime, timedelta
from datetime import date as CalendarDate
from typing import Annotated, Any, Literal, Self
from uuid import UUID, uuid4

from pydantic import (
    AwareDatetime,
    ConfigDict,
    Field,
    PlainSerializer,
    RootModel,
    StringConstraints,
    WithJsonSchema,
    field_validator,
    model_validator,
)
from pydantic_core import PydanticCustomError

from src.auth import shown_names
from src.models import BaseModel, UtcDateTime, datetime_to_gmt_str
from src.utils.datetime import device_timestamp
from src.utils.query_types import SqlText

from . import transitions
from .exceptions import ReadingBatchTooLargeError
from .transitions import RegisterState

ObservationKind = Literal["SYNOP", "METAR", "SPECI"]
MAX_STATION_READINGS = 500


class StationReading(BaseModel):
    model_config = ConfigDict(extra="forbid")

    observed_at: UtcDateTime
    tag: str = Field(pattern=r"^[A-Z0-9_]{1,16}$")
    value: SqlText = Field(max_length=256)
    status: list[Annotated[SqlText, Field(max_length=64)]] = Field(max_length=32)
    raw: SqlText = Field(max_length=2048)

    @field_validator("observed_at", mode="before")
    @classmethod
    def _observed_at(cls, value: object) -> datetime:
        # The time is part of the reading's permanent key.
        observed_at = device_timestamp(value)
        now = datetime.now(UTC)
        if observed_at < now - timedelta(days=90):
            raise PydanticCustomError(
                "reading_too_old", "Reading is more than 90 days old."
            )
        if observed_at > now + timedelta(minutes=10):
            raise PydanticCustomError(
                "reading_too_early",
                "Reading is more than 10 minutes ahead of the server clock.",
            )
        return observed_at.astimezone(UTC)


class StationReadingBatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    readings: list[StationReading] = Field(
        min_length=1, max_length=MAX_STATION_READINGS
    )

    @field_validator("readings", mode="before")
    @classmethod
    def _limit_before_validating_rows(cls, value: object) -> object:
        if isinstance(value, list) and len(value) > MAX_STATION_READINGS:
            raise ReadingBatchTooLargeError()
        return value


class StationReadingReceipt(BaseModel):
    received_at: UtcDateTime
    stored: int = Field(ge=0)
    duplicates: int = Field(ge=0)
    conflicts: int = Field(ge=0)


class SynopWorkbook(BaseModel):
    """Structured FM-12 workbook values before TAC/BUFR encoding."""

    report_type: str | None = Field(default=None, max_length=8)
    day: str | None = Field(default=None, max_length=2)
    time_utc: str | None = Field(default=None, max_length=2)
    station_id: str | None = Field(default=None, max_length=5)
    wind_indicator: str | None = Field(default=None, max_length=2)
    precip_indicator: str | None = Field(default=None, max_length=2)
    station_wx_indicator: str | None = Field(default=None, max_length=2)
    cloud_base: str | None = Field(default=None, max_length=2)
    visibility: str | None = Field(default=None, max_length=2)
    barometer_reading: str | None = Field(
        default=None,
        max_length=8,
        description="Barometer as read (paper column 17), in hPa with one decimal, for example 1013.2.",
    )
    visibility_km: str | None = Field(
        default=None,
        max_length=6,
        description="Visibility as typed, in kilometres; the coded VV is derived from it.",
    )
    total_cloud: str | None = Field(default=None, max_length=2)
    wind_dir: str | None = Field(default=None, max_length=3)
    wind_speed: str | None = Field(default=None, max_length=3)
    wind_gust: str | None = Field(default=None, max_length=3)
    air_temp: str | None = Field(default=None, max_length=8)
    wet_bulb: str | None = Field(default=None, max_length=8)
    dew_point: str | None = Field(default=None, max_length=8)
    relative_humidity: str | None = Field(default=None, max_length=3)
    station_pressure: str | None = Field(default=None, max_length=8)
    msl_pressure: str | None = Field(default=None, max_length=8)
    pressure_tendency: str | None = Field(default=None, max_length=2)
    pressure_change: str | None = Field(default=None, max_length=4)
    precip_amount: str | None = Field(default=None, max_length=4)
    precip_period: str | None = Field(default=None, max_length=2)
    present_wx: str | None = Field(default=None, max_length=3)
    past_wx_1: str | None = Field(default=None, max_length=2)
    past_wx_2: str | None = Field(default=None, max_length=2)
    low_cloud_amount: str | None = Field(default=None, max_length=2)
    low_cloud_type: str | None = Field(default=None, max_length=2)
    mid_cloud_type: str | None = Field(default=None, max_length=2)
    high_cloud_type: str | None = Field(default=None, max_length=2)
    s3_state_of_sky: str | None = Field(default=None, max_length=8)
    s3_cloud_dir_low: str | None = Field(default=None, max_length=3)
    s3_cloud_dir_mid: str | None = Field(default=None, max_length=3)
    s3_cloud_dir_high: str | None = Field(default=None, max_length=3)
    s3_max_temp: str | None = Field(default=None, max_length=8)
    s3_min_temp: str | None = Field(default=None, max_length=8)
    s3_baro_change_24h: str | None = Field(default=None, max_length=8)
    s3_rainfall_24h: str | None = Field(default=None, max_length=4)
    s3_layer1_amount: str | None = Field(default=None, max_length=2)
    s3_layer1_form: str | None = Field(default=None, max_length=2)
    s3_layer1_height: str | None = Field(default=None, max_length=4)
    s3_layer2_amount: str | None = Field(default=None, max_length=2)
    s3_layer2_form: str | None = Field(default=None, max_length=2)
    s3_layer2_height: str | None = Field(default=None, max_length=4)
    s3_layer3_amount: str | None = Field(default=None, max_length=2)
    s3_layer3_form: str | None = Field(default=None, max_length=2)
    s3_layer3_height: str | None = Field(default=None, max_length=4)
    s3_layer4_amount: str | None = Field(default=None, max_length=2)
    s3_layer4_form: str | None = Field(default=None, max_length=2)
    s3_layer4_height: str | None = Field(default=None, max_length=4)
    s3_special_phenomena: str | None = Field(default=None, max_length=120)
    s3_group_909: str | None = Field(
        default=None,
        max_length=8,
        description="Precipitation timing and duration (909Rtdc), the Region IV group 9SpSpspsp with SpSp 09, reported with 6RRRtR: five digits starting 909. Rt and dc are not decoded.",
    )
    time_mark_anemograph: str | None = Field(default=None, max_length=16)
    time_mark_barograph: str | None = Field(default=None, max_length=16)
    time_mark_rain_recorder: str | None = Field(default=None, max_length=16)
    time_mark_thermohygrograph: str | None = Field(default=None, max_length=16)
    s3_sunshine_24h: str | None = Field(default=None, max_length=3)
    s3_ground_state: str | None = Field(default=None, max_length=1)
    s3_ground_jjj: str | None = Field(default=None, max_length=3)
    s5_national: str | None = Field(default=None, max_length=400)
    s3_remarks: str | None = Field(default=None, max_length=4000)
    metar_text: str | None = Field(
        default=None,
        max_length=400,
        description="The METAR typed or copied by the observer. An element that differs from the observation is a warning. A wind or temperature that is not possible, or a group before any trend or remark that no report can have, is an error.",
    )
    observer_initials: str | None = Field(default=None, max_length=4)
    notes: str | None = Field(default=None, max_length=4000)


class SynopValidationRequest(BaseModel):
    workbook: SynopWorkbook
    observed_at: UtcDateTime | None = Field(
        default=None,
        description="When given, the keyed day and hour must match this UTC time.",
    )
    is_correction: bool = Field(
        default=False,
        description="True when the entry corrects an earlier one: `expected_metar` then carries the `COR` modifier.",
    )


class SynopValidationIssue(BaseModel):
    field: str
    code: str
    message: str
    severity: Literal["error", "warning"] = "error"


class SynopValidationErrorDetail(BaseModel):
    """Why a SYNOP was refused: a summary and every issue, warnings included."""

    message: str = Field(
        description="Summary naming the first few errors, for a banner or toast."
    )
    issues: list[SynopValidationIssue] = Field(
        description="Every issue found; at least one has severity `error`."
    )


class EregisterValidationError(BaseModel):
    """422 body when a SYNOP workbook fails validation on save, correct or accept."""

    detail: SynopValidationErrorDetail


class SynopDecoded(BaseModel):
    """SI values decoded from the coded groups; missing or unobserved is null."""

    international_data_subcategory: int | None = None
    is_nil_report: bool = False
    air_temperature_k: float | None = None
    wet_bulb_k: float | None = None
    dew_point_k: float | None = None
    max_temperature_k: float | None = None
    min_temperature_k: float | None = None
    station_pressure_pa: float | None = None
    mean_sea_level_pressure_pa: float | None = None
    wind_direction_deg: int | None = None
    wind_speed_ms: float | None = None
    wind_gust_ms: float | None = None
    relative_humidity_percent: int | None = None
    visibility_m: float | None = None
    total_cloud_percent: int | None = None
    precipitation_kg_m2: float | None = None
    rainfall_24h_kg_m2: float | None = None
    pressure_change_24h_pa: float | None = None
    sunshine_24h_hours: float | None = None
    ground_state: int | None = None
    qfe_pa: float | None = Field(
        default=None,
        description="QFE from the station pressure and the station's QFE offset.",
    )
    qnh_pa: float | None = Field(
        default=None,
        description="QNH from the mean sea level pressure and the station's QNH offset.",
    )


class SynopValidationResponse(BaseModel):
    valid: bool
    issues: list[SynopValidationIssue] = Field(default_factory=list)
    normalized: SynopWorkbook
    decoded: SynopDecoded = Field(default_factory=SynopDecoded)
    expected_metar: str | None = Field(
        default=None,
        description="The METAR the observation implies, for the observer to copy and edit.",
    )


# Kept in the request schemas so existing clients stay valid; never stored from a client.
IGNORED_BUFR = (
    "Read-only: ignored on write. The server writes the BUFR record (and any "
    "reviewer override) at acceptance and sending; a save stores none, or an "
    "error record when the station settings could not be read."
)
IGNORED_IWXXM = (
    "Read-only: ignored on write. The server writes the IWXXM record at acceptance "
    "and sending; a save stores none, or an error record when the station settings "
    "could not be read."
)


class RegisterObservationWrite(BaseModel):
    station_id: str = Field(min_length=1, max_length=64)
    station_name: str | None = Field(default=None, max_length=200)
    aerodrome_icao: str | None = Field(default=None, min_length=4, max_length=4)
    kind: ObservationKind
    observed_at: UtcDateTime
    issued_at: UtcDateTime | None = None
    body: dict[str, Any] = Field(default_factory=dict)
    raw_tac: str | None = Field(default=None, max_length=12000)
    bufr: dict[str, Any] | None = Field(default=None, description=IGNORED_BUFR)
    iwxxm: dict[str, Any] | None = Field(default=None, description=IGNORED_IWXXM)


def _exact_gmt(moment: datetime) -> str:
    return f"{datetime_to_gmt_str(moment)[:-1]}.{moment.microsecond:06d}Z"


# The time of the last change names a version, so two saves within one second must not
# look alike: the only time of the register that is given exactly.
VersionTime = Annotated[
    datetime,
    PlainSerializer(_exact_gmt, return_type=str, when_used="json"),
    WithJsonSchema({"type": "string", "format": "date-time"}, mode="serialization"),
]


class RegisterObservationRead(RegisterObservationWrite):
    bufr: dict[str, Any] | None = Field(
        default=None,
        description=(
            "The server's BUFR record: message, checks, validity and any reviewer "
            "override (`override`: by, by_name, at, reason, record_sha256)."
        ),
    )
    iwxxm: dict[str, Any] | None = Field(
        default=None, description="The server's IWXXM record: XML, validity, errors."
    )
    id: UUID
    state: RegisterState
    qc_notes: str | None = None
    qc_by: str | None = None
    qc_at: UtcDateTime | None = None
    review_outcome: Literal["reviewed", "query"] | None = None
    review_note: str | None = None
    reviewed_by: str | None = None
    reviewed_at: UtcDateTime | None = None
    wis2_topic: str | None = None
    wis2_message_id: str | None = None
    wis2_published_at: UtcDateTime | None = None
    supersedes_id: UUID | None = None
    actor_id: str
    actor_name: str | None = Field(
        default=None, description="Who recorded it (listing only)."
    )
    coded: str | None = Field(
        default=None, description="The coded FM 12 row (SYNOP, listing only)."
    )
    issues: list[SynopValidationIssue] = Field(
        default_factory=list,
        description="Validation findings, warnings included (SYNOP, listing only).",
    )
    created_at: UtcDateTime
    updated_at: VersionTime

    allowed_actions: list[str] = Field(
        default_factory=list,
        description=(
            "The QC actions this state allows: accept, reject, reopen, correct "
            "(accept only for SYNOP). Computed from the state and kind alone: a WIS2 "
            "file or email already queued or sent can still refuse reject, reopen "
            "or a re-save, and the 409 detail says why."
        ),
    )

    @field_validator("bufr")
    @classmethod
    def _show_override_name(
        cls, record: dict[str, Any] | None
    ) -> dict[str, Any] | None:
        """An override saved before the shared name rule can hold an email address as
        the reviewer's name. The stored record keeps it; readers do not see it."""
        if record is None or not isinstance(record.get("override"), dict):
            return record
        override = record["override"]
        if not isinstance(override.get("by_name"), str):
            return record
        name = shown_names.stored_name(override["by_name"])
        return {**record, "override": {**override, "by_name": name}}

    @field_validator("body", mode="before")
    @classmethod
    def _object_body(cls, value: Any) -> Any:
        # A decision is saved before its reply is built, so one stored body that is
        # not an object must not turn the reply into a server error.
        return value if isinstance(value, dict) else {}

    @model_validator(mode="after")
    def _fill_allowed_actions(self) -> Self:
        # Derived, never read from the stored row or from a client.
        self.allowed_actions = transitions.allowed_actions(
            self.state, synop=self.kind == "SYNOP"
        )
        return self


class RegisterObservationList(BaseModel):
    observations: list[RegisterObservationRead]
    total: int = Field(default=0, description="Matching rows before paging.")


class RegisterObservationCorrection(BaseModel):
    """The replacement for an observation; station, kind and time are kept."""

    model_config = ConfigDict(extra="forbid")

    body: dict[str, Any]
    station_name: str | None = Field(default=None, max_length=200)
    aerodrome_icao: str | None = Field(default=None, min_length=4, max_length=4)
    issued_at: Annotated[UtcDateTime, AwareDatetime()] | None = None
    raw_tac: str | None = Field(default=None, max_length=12000)
    bufr: dict[str, Any] | None = Field(default=None, description=IGNORED_BUFR)
    iwxxm: dict[str, Any] | None = Field(default=None, description=IGNORED_IWXXM)
    reason: str | None = Field(default=None, max_length=1000)


class RegisterObservationCreate(RegisterObservationWrite):
    model_config = ConfigDict(extra="forbid")

    station_id: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)
    ]
    observed_at: Annotated[UtcDateTime, AwareDatetime()]
    issued_at: Annotated[UtcDateTime, AwareDatetime()] | None = None
    id: UUID = Field(default_factory=uuid4)


class ReviewRequest(BaseModel):
    outcome: Literal["reviewed", "query"]
    note: str | None = Field(
        default=None,
        max_length=1000,
        description="Required for a query; optional for reviewed.",
    )
    updated_at: Annotated[UtcDateTime, AwareDatetime()] | None = Field(
        default=None,
        description=(
            "`updated_at` of the record the reviewer opened. When sent and the "
            "record changed since, the review is refused with 409."
        ),
    )


class ReviewDaySeen(BaseModel):
    id: UUID
    updated_at: Annotated[UtcDateTime, AwareDatetime()]


class ReviewDayRequest(BaseModel):
    station_id: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)
    ]
    date: CalendarDate = Field(
        description="The day in Grenada local time (UTC-4), YYYY-MM-DD.",
    )
    outcome: Literal["reviewed", "query"]
    note: str | None = Field(
        default=None,
        max_length=1000,
        description="Required for a query; optional for reviewed.",
    )
    seen: list[ReviewDaySeen] | None = Field(
        default=None,
        max_length=500,
        description=(
            "The records and `updated_at` values the reviewer loaded for the day. "
            "When sent, a record missing from the list or saved since is skipped "
            "and counted in `skipped_changed`, never marked. Omit it to mark "
            "every unreviewed record (no stale-record guard)."
        ),
    )


class ReviewDayResult(BaseModel):
    reviewed: int = Field(description="Records marked by this request.")
    skipped_own: int = Field(
        description="Left alone: recorded by the reviewer (a different person reviews)."
    )
    skipped_already: int = Field(
        description="Left alone: already reviewed (reviewed or query)."
    )
    skipped_changed: int = Field(
        default=0,
        description=(
            "Left alone: saved or added after the reviewer loaded the day "
            "(only when `seen` was sent); open the day again to review them."
        ),
    )


class QcDecisionRequest(BaseModel):
    reason: str | None = Field(
        default=None,
        max_length=1000,
        description="Required to reject or reopen; optional note when accepting.",
    )
    updated_at: Annotated[UtcDateTime, AwareDatetime()] | None = Field(
        default=None,
        description=(
            "`updated_at` of the record the reviewer opened. When sent and the "
            "record changed since, the decision is refused with 409."
        ),
    )


PressureAmount = Literal[
    "total_correction_hpa", "qfe_offset_hpa", "sea_level_offset_hpa", "qnh_offset_hpa"
]


class StationSettings(BaseModel):
    """Fixed amounts (hPa) the register uses to work out the pressures.

    Station pressure = barometer as read + total correction; QFE = station
    pressure + QFE offset; mean sea level pressure = station pressure + sea level
    offset; QNH = mean sea level pressure + QNH offset. 78958 is seeded with the
    owner-confirmed 0.0, 0.3, 1.0 and 0.1; other stations start empty.
    """

    station_id: str
    total_correction_hpa: float | None = Field(
        default=None, description="Total barometer correction; null until supplied."
    )
    qfe_offset_hpa: float | None = Field(
        default=None, description="QFE minus station pressure; null until supplied."
    )
    sea_level_offset_hpa: float | None = Field(
        default=None,
        description="Mean sea level pressure minus station pressure; null until supplied.",
    )
    qnh_offset_hpa: float | None = Field(
        default=None,
        description="QNH minus mean sea level pressure; null until supplied.",
    )
    pending: list[PressureAmount] = Field(
        default_factory=list, description="The amounts that are still empty."
    )
    sends_enabled: bool = Field(
        default=True,
        description=(
            "Whether approving an observation queues its WIS2 file and email. "
            "While false, hand WIS2 and email sends are refused too."
        ),
    )
    send_from: UtcDateTime | None = Field(
        default=None,
        description=(
            "First UTC hour eRegister may send; earlier hours are record only. "
            "Null until a person sets it."
        ),
    )
    updated_at: UtcDateTime | None = None
    updated_by: str | None = None


class StationSettingsUpdate(BaseModel):
    """All four amounts are required: send an explicit null to clear one."""

    total_correction_hpa: float | None = Field(ge=-20, le=20)
    qfe_offset_hpa: float | None = Field(ge=-20, le=20)
    sea_level_offset_hpa: float | None = Field(ge=-20, le=20)
    qnh_offset_hpa: float | None = Field(ge=-20, le=20)


class StationSendingUpdate(BaseModel):
    """Turn the sends queued on approval on or off for one station."""

    enabled: bool
    send_from: AwareDatetime | None = Field(
        default=None,
        description=(
            "First whole UTC hour eRegister may send. Omitted keeps the stored one."
        ),
    )
    expected_send_from: AwareDatetime | None = Field(
        default=None,
        description=(
            "The first hour the caller read, null for none. When present and no "
            "longer the stored one, nothing changes (409). Omitted is not checked."
        ),
    )

    @field_validator("send_from")
    @classmethod
    def whole_hour(cls, value: datetime | None) -> datetime | None:
        if value is None:
            return None
        try:
            value = value.astimezone(UTC)
        except OverflowError as error:
            raise ValueError("send_from is outside the calendar") from error
        if value.minute or value.second or value.microsecond:
            raise ValueError("send_from must be a whole hour")
        return value


StationSourceKind = Literal["manual", "automatic"]
StationSchedule = Literal["automatic", "manual", "hybrid"]
STATION_ID_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$"
# WMO-No. 1192 WIGOS identifier: 0-<issuer>-<issue number>-<local identifier>.
WIGOS_ID_PATTERN = r"^0-\d{1,5}-\d{1,5}-[A-Za-z0-9]{1,16}$"
AERODROME_ICAO_PATTERN = r"^[A-Z]{4}$"
ALL_HOURS = list(range(24))
UtcHour = Annotated[int, Field(ge=0, le=23)]


class StationRecord(BaseModel):
    """One station in the observation station registry (ADR-0032)."""

    station_id: str
    name: str | None = None
    wigos_id: str | None = Field(
        default=None, description="WIGOS identifier, for example 0-20000-0-78958."
    )
    aerodrome_icao: str | None = Field(
        default=None,
        description="ICAO location indicator of the station's aerodrome, used in the "
        "METAR the register builds; null uses the default TGPY.",
    )
    source_kind: StationSourceKind = Field(
        description="`manual` observer station or `automatic` weather station."
    )
    schedule: StationSchedule = Field(
        description="Derived publish schedule: `manual` (all 24 hours), `hybrid` "
        "(some hours) or `automatic`."
    )
    manual_hours_utc: list[int] = Field(
        description="UTC hours (0-23) the observer publishes; empty for automatic."
    )
    active: bool
    created_at: UtcDateTime
    updated_at: UtcDateTime


class StationRecordList(BaseModel):
    stations: list[StationRecord]


class StationCreate(BaseModel):
    """Add a station. An automatic station never has observer hours."""

    station_id: str = Field(pattern=STATION_ID_PATTERN)
    name: str | None = Field(default=None, min_length=1, max_length=200)
    wigos_id: str | None = Field(default=None, pattern=WIGOS_ID_PATTERN)
    aerodrome_icao: str | None = Field(default=None, pattern=AERODROME_ICAO_PATTERN)
    source_kind: StationSourceKind
    manual_hours_utc: list[UtcHour] | None = Field(
        default=None,
        max_length=24,
        description="Manual stations only; omitted means all 24 hours.",
    )
    active: bool = True


class StationUpdate(BaseModel):
    """Change a station; omitted keys stay as they are. `station_id` is fixed."""

    name: str | None = Field(default=None, min_length=1, max_length=200)
    wigos_id: str | None = Field(default=None, pattern=WIGOS_ID_PATTERN)
    aerodrome_icao: str | None = Field(default=None, pattern=AERODROME_ICAO_PATTERN)
    source_kind: StationSourceKind | None = None
    manual_hours_utc: list[UtcHour] | None = Field(default=None, max_length=24)
    active: bool | None = None


PressureTrend = Literal["rising", "steady", "falling"]


class PublicObservation(BaseModel):
    """Decoded, public subset of one MBIA SYNOP; no staff or QC fields."""

    station_id: str
    station_name: str | None = None
    observed_at: UtcDateTime
    status: Literal["provisional", "accepted", "historical"]
    temperature_c: float | None = None
    dew_point_c: float | None = None
    relative_humidity: int | None = None
    wind_calm: bool = False
    wind_direction_deg: int | None = None
    wind_direction: str | None = None
    wind_speed_kt: int | None = None
    wind_speed_mph: int | None = None
    msl_pressure_hpa: float | None = None
    pressure_trend: PressureTrend | None = None
    pressure_change_hpa: float | None = None
    rain_mm: float | None = None
    rain_trace: bool = False
    rain_period_hours: int | None = None
    rain_24h_mm: float | None = None
    weather: str | None = None
    cloud_oktas: int | None = None
    cloud: str | None = None
    # Register item 8 (visibility), typed in kilometres.
    visibility_km: float | None = None
    # Register item 11, the gust cell, converted like the wind speed.
    wind_gust_kt: int | None = None
    wind_gust_mph: int | None = None
    # Section 3 maximum and minimum temperature (items 39-42). On the current
    # conditions: the highest and lowest so far today (``public._day_extremes``).
    max_temperature_c: float | None = None
    min_temperature_c: float | None = None
    max_temperature_provisional: bool = Field(
        default=False,
        description="`max_temperature_c` comes from an hour that is not accepted yet.",
    )
    min_temperature_provisional: bool = Field(
        default=False,
        description="`min_temperature_c` comes from an hour that is not accepted yet.",
    )
    max_temperature_due_at: UtcDateTime | None = Field(
        default=None,
        description=(
            "When the day's first maximum is read, while `observed_at` is before it. "
            "`max_temperature_c` is null until then."
        ),
    )
    min_temperature_due_at: UtcDateTime | None = Field(
        default=None,
        description=(
            "When the day's first minimum is read, while `observed_at` is before it. "
            "`min_temperature_c` is null until then."
        ),
    )
    # Register item 7 (h): the band the lowest cloud base is in. The upper
    # bound is null for "2500 m or more"; both are null when the sky is clear.
    cloud_base_min_m: int | None = None
    cloud_base_max_m: int | None = None


class PublicCurrentConditions(BaseModel):
    observation: PublicObservation | None = None


class PublicMonthSummary(BaseModel):
    """MBIA month-to-date figures aggregated from the register; no staff fields."""

    station_id: str
    station_name: str | None = None
    month: str
    period_start: UtcDateTime
    period_end: UtcDateTime
    last_observation_at: UtcDateTime
    observation_count: int
    days_elapsed: int
    rain_report_days: int
    rainfall_mm: float | None = None
    rain_days: int | None = None
    rain_day_threshold_mm: float
    max_temperature_c: float | None = None
    max_temperature_at: UtcDateTime | None = None
    min_temperature_c: float | None = None
    min_temperature_at: UtcDateTime | None = None
    heavy_rain_days: int | None = Field(
        default=None, description="Days with a 24 h total of 10 mm or more (R10mm)."
    )
    heavy_rain_threshold_mm: float = 10.0
    longest_dry_spell_days: int | None = Field(
        default=None,
        description="Longest run of reported days under 1 mm (CDD); a day without a total breaks it.",
    )
    longest_dry_spell_start: CalendarDate | None = None
    longest_dry_spell_end: CalendarDate | None = None
    current_dry_spell_days: int | None = Field(
        default=None,
        description="Dry days in a row up to the latest reported day; 0 if it rained; null when the latest total is more than a day old.",
    )
    dry_day_threshold_mm: float = 1.0
    mean_wind_kt: float | None = Field(
        default=None, description="Mean of the reported wind speeds, calm as 0 kn."
    )
    prevailing_wind_direction: str | None = Field(
        default=None,
        description="Most frequent 8-point direction of non-calm readings.",
    )
    max_gust_kt: int | None = None
    max_gust_at: UtcDateTime | None = None
    provisional: bool


class PublicMonthSummaryResponse(BaseModel):
    summary: PublicMonthSummary | None = None


class ClimateSeasonMetric(BaseModel):
    value: float | None
    days_counted: int
    days_expected: int
    incomplete_months: list[str]
    reason: str | None


class ClimateSeasonSummary(BaseModel):
    period_start: CalendarDate
    period_end: CalendarDate
    rainfall: ClimateSeasonMetric
    wet_days: ClimateSeasonMetric
    tmax: ClimateSeasonMetric
    tmin: ClimateSeasonMetric
    provisional: bool


class ClimateIndices(BaseModel):
    """Core ETCCDI / Climpact indices for one period; null when not reported."""

    period: str
    txx: float | None = None
    txx_on: CalendarDate | None = None
    tnn: float | None = None
    tnn_on: CalendarDate | None = None
    rx1day: float | None = None
    rx1day_on: CalendarDate | None = None
    r10mm: int | None = None
    cdd: int | None = None
    cwd: int | None = None
    r20mm: int | None = None
    prcptot: float | None = None
    sdii: float | None = None
    rx5day: float | None = None
    txge30: int | None = None
    txge35: int | None = None
    tmm: float | None = None
    tx_days: int
    tn_days: int
    rain_days_reported: int
    tmm_days: int = Field(
        description="Days in the period with both Tx and Tn (the days TMm uses)."
    )
    expected_days: int = Field(
        description="Days in the whole period (28 to 31 for a month, 365 or 366 for a year)."
    )
    incomplete: list[Literal["rain", "tx", "tn", "tm"]] = Field(
        description=(
            "Variables whose indices are withheld (null) by the ETCCDI missing-data "
            "rule: more than 3 missing days in a month, or more than 15 in a year or "
            "any month missing. `rain` covers every rainfall index, `tx` TXx, TXge30 "
            "and TXge35, `tn` TNn, `tm` TMm. Compare the matching `*_days` with "
            "`expected_days`."
        )
    )


class ClimateIndicesYear(BaseModel):
    station_id: str
    year: int
    annual: ClimateIndices
    months: list[ClimateIndices]
    provisional: bool
    to_date: bool = Field(
        default=False,
        description="The year is not over, so `annual` is for the year to date.",
    )


class ClimateIndicesRecordYear(BaseModel):
    year: int
    annual: ClimateIndices
    provisional: bool
    to_date: bool = Field(
        default=False,
        description="The year is not over, so `annual` is for the year to date.",
    )


class ClimateIndicesResponse(BaseModel):
    climate: ClimateIndicesYear | None = None
    years: list[ClimateIndicesRecordYear] | None = Field(
        default=None,
        description=(
            "Whole-year values for every year with readings, oldest first, with "
            "the same missing-data rule as `climate.annual`; null when they "
            "could not be calculated."
        ),
    )


SendTarget = Literal["email", "wis2"]
SendStatus = Literal["queued", "sent", "failed"]


class SendObservationRequest(BaseModel):
    resend: bool = Field(
        default=False,
        description="Send again although this observation already went to the same target.",
    )


class ObservationSend(BaseModel):
    """One email or WIS2 hand-off of a register observation."""

    id: UUID
    observation_id: UUID
    target: SendTarget
    status: SendStatus
    recipients: int | None = None
    attempts: int
    last_error: str | None = None
    queued_at: UtcDateTime
    sent_at: UtcDateTime | None = None
    is_correction: bool = False
    correction_indicator: str | None = Field(
        default=None,
        description=(
            "BBB indicator of a corrected send: `CCA` for the first correction of "
            "a report, `CCB` for the next (WMO-No. 386). Null for an original."
        ),
    )


class ObservationSendList(BaseModel):
    sends: list[ObservationSend]


class WmoDeliveryDay(BaseModel):
    """One UTC day of SYNOP deliveries recorded by eRegister for a station."""

    day: CalendarDate
    expected: int = Field(description="Hourly reports (00 to 23 UTC) already due.")
    on_time: int = Field(description="Sent to WIS2 within the on-time window.")
    late: int = Field(description="Sent to WIS2 after the on-time window.")
    missing: int = Field(
        description="Due, with no sent record and with sending switched on."
    )
    sending_off: int = Field(
        default=0,
        description=(
            "Unsent hours while the station's sending switch was off, or before its "
            "`send_from`: record only by design, so not counted as expected, late or "
            "missing."
        ),
    )


class WmoDeliveries(BaseModel):
    station_id: str
    on_time_minutes: int
    days: list[WmoDeliveryDay] = Field(description="Oldest first, ending today (UTC).")
    source_note: str


QmsMetricStatus = Literal["met", "not_met", "unmeasured"]
QmsMetricUnit = Literal["hours", "checks"]


class QmsMetric(BaseModel):
    """One GMS quality target and what the system could measure against it."""

    key: str
    label: str
    target_percent: float = Field(description="The target; the measure must reach it.")
    value_percent: float | None = Field(
        description="Measured percent, rounded down to two places; null when unmeasured."
    )
    status: QmsMetricStatus
    numerator: int | None = Field(description="Units that met the measure.")
    denominator: int | None = Field(description="Units counted.")
    unit: QmsMetricUnit = Field(
        description="What numerator and denominator count: hours or uptime checks."
    )
    scope: str = Field(description="Exactly what is counted, and what is not.")
    unmeasured_reason: str | None = Field(
        description="Why value_percent is null; null when measured."
    )


class QmsMetrics(BaseModel):
    station_id: str
    start: CalendarDate = Field(description="First UTC day, inclusive.")
    end: CalendarDate = Field(description="Last UTC day, inclusive.")
    generated_at: UtcDateTime
    metrics: list[QmsMetric]


MissingHourStatus = Literal["sent", "late", "recorded", "missing", "pending"]


class MissingHour(BaseModel):
    hour: UtcDateTime = Field(description="Start of the observation hour, UTC.")
    status: MissingHourStatus = Field(
        description="`sent` to WIS2 on time, `late` (sent after the window), "
        "`recorded` in the register but not sent, `missing` (nothing recorded or sent "
        "and the window has passed) or `pending` (not due yet)."
    )
    sent_at: UtcDateTime | None = Field(
        default=None, description="When it was sent to WIS2, if it was."
    )
    observation_state: str | None = Field(
        default=None, description="Register state of the recorded SYNOP, if any."
    )


class MissingHoursCounts(BaseModel):
    sent: int
    late: int
    recorded: int
    missing: int
    pending: int


class MissingHours(BaseModel):
    station_id: str
    start: CalendarDate = Field(description="First UTC day, inclusive.")
    end: CalendarDate = Field(description="Last UTC day, inclusive.")
    generated_at: UtcDateTime
    expected_hours_utc: list[int] = Field(
        description="UTC hours of the day the station is expected to report."
    )
    counts: MissingHoursCounts
    hours: list[MissingHour]


class RecoverHourRequest(BaseModel):
    station_id: Annotated[str, Field(pattern=STATION_ID_PATTERN)]
    hour: UtcDateTime = Field(
        description="Start of the missing UTC hour; whole hour, one of the station's "
        "observer hours, not in the future."
    )


class RecoverHourResult(BaseModel):
    station_id: str
    hour: UtcDateTime
    outcome: Literal[
        "queued", "already_sent", "not_accepted", "nothing_found", "too_old"
    ] = Field(
        description="`queued`: an accepted SYNOP was handed to the WIS2 queue. "
        "`already_sent`: a WIS2 file of the hour is already queued or sent (nothing "
        "repeated). `not_accepted`: a SYNOP exists but is not accepted. "
        "`nothing_found`: the register has no SYNOP for the hour. `too_old`: the hour is "
        "more than 7 days back and is not recovered here."
    )
    message: str
    observation_id: UUID | None = None
    observation_state: str | None = None
    send_id: UUID | None = None


class SendObservationBody(RootModel[SendObservationRequest | None]):
    """Optional send options. An absent body and null are both accepted."""


class BufrOverrideRequest(BaseModel):
    reason: str = Field(
        max_length=1000,
        description=(
            "Why a failed or mismatched BUFR check may be sent anyway. Required: "
            "10 to 500 characters after cleaning."
        ),
    )


class QcDecisionBody(RootModel[QcDecisionRequest | None]):
    """Optional QC decision. An absent body and null are both accepted."""


AwcOutcome = Literal["match", "mismatch", "missing_gms", "missing_awc"]


class AwcCrosscheckRead(BaseModel):
    """One advisory comparison of the observer's METAR with the AWC report for an hour."""

    station_icao: str = Field(description="The aerodrome (AWC identifier).")
    hour_at: UtcDateTime = Field(description="The UTC hour compared.")
    outcome: AwcOutcome = Field(
        description="match, mismatch, missing_gms (no observer METAR) or missing_awc (no AWC report)."
    )
    source: str = Field(description="Where the independent copy came from.")
    source_issued_at: UtcDateTime | None = Field(
        default=None, description="The AWC report time."
    )
    fetched_at: UtcDateTime = Field(description="When the AWC payload was read.")
    awc_raw: str | None = None
    gms_observation_id: UUID | None = None
    gms_kind: str | None = None
    gms_raw: str | None = Field(default=None, description="The observer's METAR text.")
    differences: dict[str, dict[str, Any]] = Field(
        default_factory=dict,
        description="Each element that disagrees, with the value each side gave (null when not read).",
    )


class AwcFailureRead(BaseModel):
    station_icao: str
    failed_at: UtcDateTime
    outcome: Literal[
        "timeout", "rate_limited", "http_error", "malformed", "internal_error"
    ]
    detail: str | None = None


class AwcCrosscheckList(BaseModel):
    results: list[AwcCrosscheckRead]
    total: int = Field(default=0, description="Matching rows before paging.")
    last_failure: AwcFailureRead | None = Field(
        default=None, description="The latest AWC fetch that produced no payload."
    )


# Automatic value checks (#1310): sane bounds, so a typo cannot switch a check into
# nonsense (a step window of years, a stuck run of thousands).
QC_ELEMENT_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$"
QC_VALUE_BOUND = 1_000_000.0
QC_MAX_WINDOW_MINUTES = 1440
QC_MAX_STUCK_COUNT = 48
QC_MAX_SPIKE_WINDOW = 200
QC_MAX_SIGMA = 20.0


class QcLimitsUpdate(BaseModel):
    """Every limit is required: send an explicit null to switch one check off."""

    model_config = ConfigDict(extra="forbid")

    station_id: Annotated[str, StringConstraints(pattern=STATION_ID_PATTERN)] | None = (
        Field(
            default=None,
            description="Set the override for this station; null sets the default for every station.",
        )
    )
    range_min: float | None = Field(
        ge=-QC_VALUE_BOUND, le=QC_VALUE_BOUND, allow_inf_nan=False
    )
    range_max: float | None = Field(
        ge=-QC_VALUE_BOUND, le=QC_VALUE_BOUND, allow_inf_nan=False
    )
    max_step: float | None = Field(
        gt=0,
        le=QC_VALUE_BOUND,
        allow_inf_nan=False,
        description="Largest accepted change between two values; pairs with `step_window_minutes`.",
    )
    step_window_minutes: int | None = Field(
        gt=0,
        le=QC_MAX_WINDOW_MINUTES,
        description="Step check applies within this gap.",
    )
    stuck_count: int | None = Field(
        ge=2,
        le=QC_MAX_STUCK_COUNT,
        description="Equal values in a row that flag a stuck sensor.",
    )
    spike_window: int | None = Field(
        ge=3,
        le=QC_MAX_SPIKE_WINDOW,
        description="Earlier values the spike check reads; pairs with `spike_sigma`.",
    )
    spike_sigma: float | None = Field(gt=0, le=QC_MAX_SIGMA, allow_inf_nan=False)

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        if (
            self.range_min is not None
            and self.range_max is not None
            and self.range_min > self.range_max
        ):
            raise ValueError("range_min must not be above range_max")
        if (self.max_step is None) != (self.step_window_minutes is None):
            raise ValueError(
                "max_step and step_window_minutes are set together or both null"
            )
        if (self.spike_window is None) != (self.spike_sigma is None):
            raise ValueError(
                "spike_window and spike_sigma are set together or both null"
            )
        return self


class QcLimitsRead(BaseModel):
    """The thresholds of one element for one station (null station: the default)."""

    station_id: str | None = None
    element: str
    range_min: float | None = None
    range_max: float | None = None
    max_step: float | None = None
    step_window_minutes: int | None = None
    stuck_count: int | None = None
    spike_window: int | None = None
    spike_sigma: float | None = None
    updated_at: UtcDateTime


class QcLimitsList(BaseModel):
    limits: list[QcLimitsRead]


class QcFlaggedObservation(BaseModel):
    """A stored station value that failed an automatic check (warn only)."""

    station_id: str
    element: str
    valid_time_utc: UtcDateTime
    source: str
    value: float | None = None
    unit: str | None = None
    qc_flags: list[str]


class QcFlaggedList(BaseModel):
    observations: list[QcFlaggedObservation]
