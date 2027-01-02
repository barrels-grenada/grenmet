"""The typed fields of each request kind. Adding a kind is a change here, in
``RequestKind`` and in the site's form; there is no form builder.

Every form asks only for what staff need to act. ``AssistanceDetails`` asks for the
kind of help and never for a condition or a diagnosis.
"""

from datetime import date, timedelta
from enum import Enum
from typing import Annotated, Any, Literal, Self

from pydantic import BeforeValidator, ConfigDict, Field, model_validator

from src.models import BaseModel
from src.utils.datetime import utc_now
from src.utils.text import clean_reason, refuse_nul
from src.utils.timezones import GRENADA, local_today, utc_to_local

from .models import PropertyCategory, RequestKind

#: How far a date may be from today, either way. The site's page has the same limit
#: (``apps/web/mbia/src/lib/requests.ts``).
MAX_DAYS = 365


def _plain(value: Any) -> Any:
    """Take out control, direction and invisible characters; NUL is refused.

    Before the length rules, so padding cannot stand in for an answer."""
    return clean_reason(refuse_nul(value)) if isinstance(value, str) else value


def _one_line(value: Any) -> Any:
    clean = _plain(value)
    return " ".join(clean.splitlines()) if isinstance(clean, str) else clean


Text = Annotated[str, BeforeValidator(_plain)]
#: A name or a place: a line break in it could pass for another line of a record.
Line = Annotated[str, BeforeValidator(_one_line)]


#: Checked when a new request is stored, not on the models: a stored answer stays
#: readable, and a second try still gets its reference, after its date has passed.
_PAST_DATES = ("lost_on", "visited_on", "occurred_on")
_COMING_DATES = ("travel_date", "flight_date", "start_date", "end_date")


def check_dates(details: BaseModel) -> None:
    """Raises ``ValueError`` for a date on the wrong side of today."""
    today = local_today()
    for field in _PAST_DATES:
        value = getattr(details, field, None)
        if value and not today - timedelta(days=MAX_DAYS) <= value <= today:
            raise ValueError(f"{field} must be today or in the past year")
    if (
        isinstance(details, (NoiseDetails, FootageDetails))
        and details.occurred_on == today
    ):
        end = details.heard_at if isinstance(details, NoiseDetails) else details.to_time
        if end > utc_to_local(utc_now(), GRENADA).strftime("%H:%M"):
            raise ValueError("The time cannot be in the future")
    for field in _COMING_DATES:
        value = getattr(details, field, None)
        if value and not today <= value <= today + timedelta(days=MAX_DAYS):
            raise ValueError(f"{field} must be today or in the coming year")


ClockTime = Annotated[str, Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")]
FlightNumber = Annotated[str, Field(pattern=r"^[A-Za-z0-9 ]{2,10}$")]


class FormModel(BaseModel):
    """Trims text and refuses unknown fields, so nothing unasked is stored."""

    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")


class AssistanceNeed(str, Enum):
    WHEELCHAIR = "wheelchair"
    STEP_FREE_BOARDING = "step_free_boarding"
    GUIDING = "guiding"
    COMMUNICATION = "communication"
    OTHER = "other"


class TravelDirection(str, Enum):
    ARRIVING = "arriving"
    DEPARTING = "departing"


class FeedbackType(str, Enum):
    FEEDBACK = "feedback"
    COMPLIMENT = "compliment"


class LostPropertyDetails(FormModel):
    kind: Literal[RequestKind.LOST_PROPERTY]
    category: PropertyCategory
    description: Text = Field(min_length=5, max_length=500)
    lost_on: date
    lost_where: Line = Field(min_length=2, max_length=200)
    flight_number: FlightNumber | None = None


class AssistanceDetails(FormModel):
    kind: Literal[RequestKind.ASSISTANCE]
    needs: list[AssistanceNeed] = Field(min_length=1, max_length=len(AssistanceNeed))
    direction: TravelDirection
    travel_date: date
    flight_number: FlightNumber
    #: Short on purpose: the form says not to describe a health condition.
    note: Text | None = Field(default=None, max_length=200)


class FeedbackDetails(FormModel):
    kind: Literal[RequestKind.FEEDBACK]
    type: FeedbackType
    message: Text = Field(min_length=10, max_length=2000)
    visited_on: date | None = None


class NoiseDetails(FormModel):
    kind: Literal[RequestKind.NOISE]
    occurred_on: date
    heard_at: ClockTime
    place: Line = Field(min_length=2, max_length=200)
    sound: Text = Field(min_length=5, max_length=500)
    frequency: Line = Field(min_length=2, max_length=100)


class FootageDetails(FormModel):
    kind: Literal[RequestKind.FOOTAGE]
    occurred_on: date
    from_time: ClockTime
    to_time: ClockTime
    place: Line = Field(min_length=2, max_length=200)
    reason: Text = Field(min_length=5, max_length=500)
    in_footage: Literal["yes", "no", "unsure"]
    case_reference: Line | None = Field(default=None, min_length=2, max_length=80)

    @model_validator(mode="after")
    def _short_window(self) -> Self:
        def minutes(value: str) -> int:
            return int(value[:2]) * 60 + int(value[3:])

        if not 0 < minutes(self.to_time) - minutes(self.from_time) <= 60:
            raise ValueError("Choose up to one hour on the same day")
        return self


class FilmingDetails(FormModel):
    kind: Literal[RequestKind.FILMING]
    organisation: Line | None = Field(default=None, max_length=200)
    project: Text = Field(min_length=10, max_length=1000)
    places: Text = Field(min_length=2, max_length=300)
    start_date: date
    end_date: date
    people: int = Field(ge=1, le=500)
    equipment: Text | None = Field(default=None, max_length=300)

    @model_validator(mode="after")
    def _in_order(self) -> Self:
        if self.end_date < self.start_date:
            raise ValueError("The end date must not be before the start date")
        return self


class LateOpeningDetails(FormModel):
    kind: Literal[RequestKind.LATE_OPENING]
    airline: Line = Field(min_length=2, max_length=120)
    flight_number: FlightNumber
    direction: TravelDirection
    flight_date: date
    expected_time: ClockTime
    reason: Text = Field(min_length=5, max_length=500)


class ColdStorageDetails(FormModel):
    kind: Literal[RequestKind.COLD_STORAGE]
    company: Line = Field(min_length=2, max_length=200)
    goods: Text = Field(min_length=3, max_length=300)
    pieces: int = Field(ge=1, le=100_000)
    weight_kg: int = Field(ge=1, le=200_000)
    min_temperature_c: int = Field(ge=-80, le=40)
    max_temperature_c: int = Field(ge=-80, le=40)
    start_date: date
    end_date: date
    waybill: Line | None = Field(default=None, max_length=40)

    @model_validator(mode="after")
    def _in_order(self) -> Self:
        if self.end_date < self.start_date:
            raise ValueError("The end date must not be before the start date")
        if self.max_temperature_c < self.min_temperature_c:
            raise ValueError("The highest temperature must not be below the lowest")
        return self


RequestDetails = Annotated[
    LostPropertyDetails
    | AssistanceDetails
    | FeedbackDetails
    | NoiseDetails
    | FootageDetails
    | FilmingDetails
    | LateOpeningDetails
    | ColdStorageDetails,
    Field(discriminator="kind"),
]
