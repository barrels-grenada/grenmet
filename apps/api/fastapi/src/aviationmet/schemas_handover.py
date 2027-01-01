"""Bodies of the Met Office shift handover."""

import unicodedata
from datetime import date
from enum import Enum
from typing import Annotated, Literal, Self

from pydantic import Field, StringConstraints, field_validator, model_validator

from src.models import BaseModel, TextInput, UtcDateTime

from .models import TafMessageType, TafStatus
from .schemas import ShiftDuty
from .taf_schedule import TafIssueTime

Text = StringConstraints(strip_whitespace=True, min_length=1)
#: More open faults and actions than one shift can hand over in a talk.
MAX_ITEMS = 100
#: Stands where words about a person were removed.
REMOVED = "[\u2026]"


class HandoverHeading(str, Enum):
    """What the incoming shift needs to know, in the order it is talked through."""

    SYSTEMS = "systems"
    WEATHER = "weather"
    WARNINGS = "warnings"
    AVIATION = "aviation"
    MARINE = "marine"
    EQUIPMENT = "equipment"
    CONTACTS = "contacts"
    ACTIONS = "actions"
    OTHER = "other"


class HandoverItemKind(str, Enum):
    FAULT = "fault"
    ACTION = "action"


class HandoverItemState(str, Enum):
    OPEN = "open"
    CLOSED = "closed"


class HandoverLine(TextInput):
    """One fact that the writer's page filled in from the records, with where it came
    from. Stored as sent and signed; the API does not compare it with the records."""

    heading: HandoverHeading
    text: Annotated[str, Text, Field(max_length=500)]
    source: Annotated[str, Text, Field(max_length=80)]
    #: The time of the fact itself, when it can age (a METAR, a forecast).
    as_of: UtcDateTime | None = None


class HandoverNote(TextInput):
    heading: HandoverHeading
    text: Annotated[str, Text, Field(max_length=2000)]


class NewHandoverItem(TextInput):
    kind: HandoverItemKind
    text: Annotated[str, Text, Field(max_length=500)]
    #: Who was told, as a role ("instrument technician"), never a name.
    told: Annotated[str, Text, Field(max_length=120)] | None = None


class CarriedHandoverItem(TextInput):
    """What became of an item of the handover before. Its text stays as it was."""

    key: str = Field(min_length=1, max_length=40)
    state: HandoverItemState
    update: Annotated[str, Text, Field(max_length=500)] | None = None


class HandoverItem(BaseModel):
    """A fault or an action. It keeps its key in every handover until it is closed."""

    key: str
    kind: HandoverItemKind
    text: str
    told: str | None
    opened_at: UtcDateTime
    state: HandoverItemState
    #: The latest word on it, and when that was written.
    update: str | None
    updated_at: UtcDateTime | None


class HandoverCreate(TextInput):
    previous_id: str | None = Field(
        max_length=100,
        description=(
            "The newest handover the writer saw, or null when there was none. A newer "
            "one is a 409: read it first."
        ),
    )
    correction: bool = Field(
        default=False,
        description="True to replace `previous_id` instead of following it",
    )
    previous_removals: int = Field(
        default=0,
        ge=0,
        description=(
            "For a correction: how many removals the writer saw on `previous_id`. More "
            "of them now is a 409, so that no removed words come back."
        ),
    )
    shift_code: Annotated[str, Text, Field(max_length=20)]
    shift_title: Annotated[str, Text, Field(max_length=60)]
    period_from: UtcDateTime
    period_to: UtcDateTime
    lines: list[HandoverLine] = Field(default_factory=list, max_length=200)
    notes: list[HandoverNote] = Field(
        default_factory=list, max_length=len(HandoverHeading)
    )
    carried: list[CarriedHandoverItem] = Field(
        default_factory=list, max_length=MAX_ITEMS
    )
    new_items: list[NewHandoverItem] = Field(default_factory=list, max_length=MAX_ITEMS)

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        if len({note.heading for note in self.notes}) != len(self.notes):
            raise ValueError("Give one note for each heading")
        if len({item.key for item in self.carried}) != len(self.carried):
            raise ValueError("Give each carried item once")
        if self.correction and self.previous_id is None:
            raise ValueError("A correction names the handover it corrects")
        return self


class HandoverAccept(TextInput):
    #: How many removals the text had when the person read it.
    seen_removals: int = Field(ge=0)
    remark: Annotated[str, Text, Field(max_length=1000)] | None = None


class HandoverCorrection(TextInput):
    text: Annotated[str, Text, Field(max_length=2000)]
    seen_corrections: int = Field(ge=0)
    seen_removals: int = Field(ge=0)


class HandoverCorrectionPublic(BaseModel):
    text: str
    created_at: UtcDateTime
    created_by_name: str | None


class RemovalReason(str, Enum):
    """Why words about a person were removed. Fixed answers, so that none names them."""

    REQUESTED = "requested"
    NOT_NEEDED = "not_needed"
    MISTAKE = "mistake"


class HandoverRemoval(TextInput):
    #: At least as long as the mark that takes their place, so no text outgrows its limit.
    words: Annotated[str, Text, Field(min_length=3, max_length=200)] = Field(
        description="Removed wherever they stand as whole words, in any letter case"
    )
    reason: RemovalReason

    @field_validator("words")
    @classmethod
    def _findable(cls, value: str) -> str:
        words = " ".join(unicodedata.normalize("NFC", value).split())
        if sum(sign.isalnum() for sign in words) < 3:
            raise ValueError("Give at least three letters or digits")
        if REMOVED in words:
            raise ValueError("Give only words that are still there")
        return words


class HandoverRemovalPublic(BaseModel):
    reason: RemovalReason
    #: In how many places of this handover the words stood.
    places: int
    removed_at: UtcDateTime
    #: Null once the name is removed, or for an account without one.
    removed_by_name: str | None


class HandoverPlace(BaseModel):
    """Another handover, and where to find it."""

    id: str
    shift_title: str
    period_from: UtcDateTime
    #: Its place in the list of handovers, newest first, from 0.
    position: int


class HandoverPublic(BaseModel):
    id: str
    shift_code: str
    shift_title: str
    period_from: UtcDateTime
    period_to: UtcDateTime
    lines: list[HandoverLine]
    notes: list[HandoverNote]
    items: list[HandoverItem]
    created_at: UtcDateTime
    #: Null once the name is removed, or for an account without one.
    created_by_name: str | None
    created_by_me: bool
    accepted_at: UtcDateTime | None
    accepted_by_name: str | None
    remark: str | None
    #: Notes added after both signatures, oldest first.
    corrections: list[HandoverCorrectionPublic]
    #: Who removed words about a person, when and why, oldest first.
    removals: list[HandoverRemovalPublic]
    corrects_id: str | None
    corrected_by_id: str | None


class HandoverPage(BaseModel):
    data: list[HandoverPublic]
    count: int
    page: int
    size: int
    total_pages: int
    #: Whether the caller may write handovers here.
    can_write: bool
    #: Whether the caller may take a shift over.
    can_accept: bool
    #: Whether the caller may remove words about a person from them.
    can_remove: bool


class HandoverRemovalResult(BaseModel):
    handover: HandoverPublic
    #: The newest other handovers where the same words still stand, at most 50.
    also_in: list[HandoverPlace]


class ShiftProduct(BaseModel):
    kind: str
    #: Grenada time as stored, ``YYYY-MM-DDTHH:MM``; empty on an undated draft.
    issued_at: str
    revision: int
    published_revision: int | None
    published_issued_at: str | None = None


class ShiftHour(BaseModel):
    hour: UtcDateTime
    #: As in the missing-hours view of the register.
    status: Literal["sent", "late", "recorded", "missing", "pending"]
    observation_state: str | None


class ShiftMetar(BaseModel):
    observed_at: UtcDateTime
    text: str


class ShiftMetarReading(BaseModel):
    #: Null when the register holds no accepted one.
    newest: ShiftMetar | None


class ShiftTimes(BaseModel):
    code: str
    #: Local wall-clock times, ``HH:MM``.
    start_time: str | None
    end_time: str | None


class ShiftTaf(BaseModel):
    aerodrome: str
    message_type: TafMessageType
    status: TafStatus
    valid_from: UtcDateTime


class ShiftWarning(BaseModel):
    """An issued warning, as it was sent."""

    text: str
    valid_from: UtcDateTime
    valid_to: UtcDateTime


class ShiftRecords(BaseModel):
    """What the handover fills in: where each record stands, never a draft's text or a
    name. Null: that source could not be read, or belongs to another organisation."""

    #: The days covered, inclusive: of issue in Grenada, and of observation in UTC.
    first_day: date
    last_day: date
    products: list[ShiftProduct] | None
    hours: list[ShiftHour] | None
    metar: ShiftMetarReading | None
    shifts: list[ShiftTimes] | None
    tafs: list[ShiftTaf]
    #: When routine TAFs go out, so that nobody is called late too soon.
    taf_issue_time: TafIssueTime
    #: The forecasts each shift owes; null: the usual ones.
    shift_duties: list[ShiftDuty] | None
    warnings: list[ShiftWarning]
