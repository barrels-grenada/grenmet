import uuid
from typing import Annotated, Self

from pydantic import (
    AfterValidator,
    Field,
    StringConstraints,
    ValidationInfo,
    model_validator,
)

from src.models import BaseModel, UtcDateTime
from src.pagination import PaginatedResponse
from src.utils.text import clean_reason

from .models import GuardPointResult, GuardReportKind


def _say_something(value: str, info: ValidationInfo) -> str:
    """Kept as typed, but it needs a letter or a number: signs that nobody sees are no
    text. NUL is refused."""
    field = (info.field_name or "text").replace("_", " ")
    if "\x00" in value:
        raise ValueError(f"The {field} must not contain NUL.")
    if not any(sign.isalnum() for sign in clean_reason(value) or ""):
        raise ValueError(f"Use a letter or number in the {field}.")
    return value


Said = AfterValidator(_say_something)


def _text(longest: int) -> StringConstraints:
    return StringConstraints(strip_whitespace=True, min_length=1, max_length=longest)


Airport = Annotated[
    str,
    StringConstraints(pattern=r"^[A-Z]{4}$"),
    Field(description="ICAO location indicator, e.g. TGPY."),
]
READABLE = Field(description="Needs a letter or a number, else 422.")
Name = Annotated[str, _text(80), Said, READABLE]
Place = Annotated[str, _text(120), Said, READABLE]
Reason = Annotated[str, _text(500), Said, READABLE]
DutyNote = Annotated[str, _text(1000), Said, READABLE]
ShiftNote = Annotated[str, _text(2000), Said, READABLE]
LongText = Annotated[str, _text(5000), Said, READABLE]
Points = Annotated[list[Name], Field(min_length=1, max_length=60)]
PerShift = Annotated[int, Field(ge=1, le=50)]


class GuardingMe(BaseModel):
    user_id: uuid.UUID
    can: list[str]


class GuardPerson(BaseModel):
    """An account and the name to show; null when the account has none."""

    user_id: uuid.UUID
    name: str | None


class GuardPeople(BaseModel):
    data: list[GuardPerson]


# --- posts and patrols --------------------------------------------------------------


class GuardPostCreate(BaseModel):
    airport: Airport
    name: Name


class GuardPostUpdate(BaseModel):
    revision: int = Field(description="The one the page showed; 409 when it moved on.")
    name: Name
    archived: bool = False


class GuardPostPublic(BaseModel):
    id: uuid.UUID
    airport: str
    name: str
    archived_at: UtcDateTime | None
    revision: int


class GuardPatrolCreate(BaseModel):
    airport: Airport
    name: Name
    points: Points
    per_shift: PerShift | None = None


class GuardPatrolUpdate(BaseModel):
    revision: int = Field(description="The one the page showed; 409 when it moved on.")
    name: Name
    points: Points
    per_shift: PerShift | None = None
    archived: bool = False


class GuardPatrolPublic(BaseModel):
    id: uuid.UUID
    airport: str
    name: str
    points: list[str]
    per_shift: int | None
    archived_at: UtcDateTime | None
    revision: int


class GuardStaffAirports(GuardPerson):
    airports: list[str]
    everywhere: bool = Field(
        description="A security manager: sees every airport without being listed."
    )


class GuardAirportsUpdate(BaseModel):
    airports: Annotated[list[Airport], Field(max_length=20)]
    shown: Annotated[list[Airport], Field(max_length=20)] = Field(
        description="The airports the page showed; 409 when somebody changed them."
    )


class GuardingSetup(BaseModel):
    staff: list[GuardStaffAirports]
    posts: list[GuardPostPublic]
    patrols: list[GuardPatrolPublic]


# --- shifts -------------------------------------------------------------------------


class StoredPost(BaseModel):
    post_id: uuid.UUID
    name: str
    officer_ids: list[uuid.UUID]
    #: The latest note left on the board in the previous 24 hours.
    note: str | None


class StoredPatrol(BaseModel):
    patrol_id: uuid.UUID
    name: str
    per_shift: int | None
    complete: int
    stopped: int
    walking: int


class StoredSummary(BaseModel):
    posts: list[StoredPost]
    patrols: list[StoredPatrol]
    reports_written: int
    reports_open: int


class GuardSummaryPost(BaseModel):
    post_id: uuid.UUID
    name: str
    officers: list[GuardPerson]
    note: str | None


class GuardSummaryPatrol(StoredPatrol):
    pass


class GuardShiftSummary(BaseModel):
    """How things stood when the shift was handed over. Counts only for reports: who may
    read them finds them in the list."""

    posts: list[GuardSummaryPost]
    patrols: list[GuardSummaryPatrol]
    reports_written: int | None = Field(
        description="Null for a person who may not read all reports."
    )
    reports_open: int | None = Field(
        description="Null for a person who may not read all reports."
    )


class GuardShiftStart(BaseModel):
    airport: Airport


class GuardShiftHandover(BaseModel):
    note: ShiftNote | None = None


class AloneReason(BaseModel):
    alone_reason: Reason | None = Field(
        default=None,
        description="Needed only from the person who did the step before: why nobody else could do this one. It stays on the record. Needs a letter or a number.",
    )


class GuardShiftAccept(AloneReason):
    pass


class GuardShiftPublic(BaseModel):
    id: uuid.UUID
    airport: str
    started_by: GuardPerson
    started_at: UtcDateTime
    handed_over_by: GuardPerson | None
    handed_over_at: UtcDateTime | None
    note: str | None
    accepted_by: GuardPerson | None
    accepted_at: UtcDateTime | None
    accepted_alone: str | None


class GuardShiftDetail(GuardShiftPublic):
    summary: GuardShiftSummary | None


class GuardShiftPage(PaginatedResponse[GuardShiftPublic]):
    pass


# --- duties -------------------------------------------------------------------------


class GuardDutyTake(BaseModel):
    post_id: uuid.UUID
    relieves: uuid.UUID | None = Field(
        default=None,
        description="The duty of the person at the post who leaves now; it ends at the same moment.",
    )
    note: DutyNote | None = Field(
        default=None,
        description="What that person passed on. Only with `relieves`. Needs a letter or a number.",
    )

    @model_validator(mode="after")
    def _note_needs_relief(self) -> Self:
        if self.note and self.relieves is None:
            raise ValueError("A note is passed on by the person who leaves")
        return self


class GuardDutyAssign(GuardDutyTake):
    officer_id: uuid.UUID


class GuardDutyLeave(BaseModel):
    note: DutyNote | None = None


class GuardDutyPublic(BaseModel):
    id: uuid.UUID
    post_id: uuid.UUID
    officer: GuardPerson
    started_at: UtcDateTime
    ended_at: UtcDateTime | None
    note: str | None


# --- rounds -------------------------------------------------------------------------


class GuardRoundStart(BaseModel):
    patrol_id: uuid.UUID


class GuardPointCheck(BaseModel):
    result: GuardPointResult
    text: LongText | None = Field(
        default=None,
        description="What is wrong. Required for `problem`; it becomes a security report. Needs a letter or a number.",
    )

    @model_validator(mode="after")
    def _problem_says_what(self) -> Self:
        if (self.result == GuardPointResult.PROBLEM) != (self.text is not None):
            raise ValueError("Say what is wrong, only for a problem")
        return self


class GuardRoundFinish(BaseModel):
    reason: Reason | None = Field(
        default=None,
        description="Required when points are not checked. Needs a letter or a number.",
    )


class GuardRoundPointPublic(BaseModel):
    id: uuid.UUID
    position: int
    name: str
    result: GuardPointResult | None
    checked_at: UtcDateTime | None


class GuardRoundPublic(BaseModel):
    id: uuid.UUID
    airport: str
    patrol_id: uuid.UUID
    patrol_name: str
    officer: GuardPerson
    started_at: UtcDateTime
    finished_at: UtcDateTime | None
    finished_by: GuardPerson | None = Field(
        description="Who ended it: the person who walked it, or a supervisor."
    )
    stopped_reason: str | None
    points_total: int
    points_checked: int
    problems: int


class GuardRoundDetail(GuardRoundPublic):
    points: list[GuardRoundPointPublic]


class GuardRoundPage(PaginatedResponse[GuardRoundPublic]):
    pass


# --- reports ------------------------------------------------------------------------


class GuardReportCreate(BaseModel):
    airport: Airport
    kind: GuardReportKind
    happened_at: UtcDateTime = Field(description="UTC when it names no zone.")
    place: Place
    text: LongText
    action_taken: LongText | None = None


class GuardReportNoteCreate(BaseModel):
    text: LongText


class GuardReportClose(AloneReason):
    outcome: LongText


class GuardReportIncident(BaseModel):
    incident_id: Annotated[str, StringConstraints(pattern=r"^inc_[0-9a-f]{16}$")]


class GuardReportNotePublic(BaseModel):
    id: uuid.UUID
    author: GuardPerson
    text: str
    created_at: UtcDateTime


class GuardReportPublic(BaseModel):
    id: uuid.UUID
    airport: str
    reference: str
    kind: GuardReportKind
    happened_at: UtcDateTime
    place: str
    reported_by: GuardPerson
    created_at: UtcDateTime
    closed_at: UtcDateTime | None


class GuardReportDetail(GuardReportPublic):
    text: str
    action_taken: str | None
    closed_by: GuardPerson | None
    outcome: str | None
    closed_alone: str | None
    notes: list[GuardReportNotePublic]
    incident_id: str | None = Field(
        description="The linked airport incident, for people who may read it."
    )
    incident_title: str | None
    in_charge: bool = Field(
        description="The caller works with this airport. Closing and linking need this and the key; the own report of another airport can only be read and added to."
    )


class GuardReportPage(PaginatedResponse[GuardReportPublic]):
    pass


# --- the board ----------------------------------------------------------------------


class GuardBoardOfficer(GuardPerson):
    duty_id: uuid.UUID
    since: UtcDateTime
    is_me: bool


class GuardBoardNote(BaseModel):
    text: str
    written_at: UtcDateTime


class GuardBoardPost(BaseModel):
    id: uuid.UUID
    name: str
    archived: bool
    officers: list[GuardBoardOfficer]
    note: GuardBoardNote | None = Field(
        description="What the last person who left the post wrote, in the last 24 hours."
    )


class GuardBoardPatrol(BaseModel):
    id: uuid.UUID
    name: str
    points: int
    per_shift: int | None
    complete: int
    stopped: int
    walking: int
    last_finished_at: UtcDateTime | None


class GuardingBoard(BaseModel):
    airports: list[str] = Field(
        description="The caller's airports with an active post or patrol, work still running, a recent duty note, or an unaccepted handover."
    )
    airport: str | None = Field(
        description="The one shown; null when nothing is set up."
    )
    no_airport: bool = Field(
        description="The caller has a role, but the security manager has not said where they work."
    )
    shift: GuardShiftPublic | None = Field(description="The shift that runs now.")
    handover: GuardShiftPublic | None = Field(
        description="The newest handover, until the shift after it is handed over too."
    )
    counted_from: UtcDateTime = Field(
        description="Rounds are counted from here: the start of the shift, or 12 hours ago when none runs."
    )
    posts: list[GuardBoardPost]
    patrols: list[GuardBoardPatrol]
    my_round_id: uuid.UUID | None
    reports_open: int | None = Field(
        description="Null for a person who may not read all reports."
    )
