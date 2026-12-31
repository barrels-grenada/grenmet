"""Request and response bodies of actions, projects and the daily report (#1873)."""

import uuid
from datetime import date
from enum import Enum
from typing import Annotated

from pydantic import AfterValidator, Field, StringConstraints

from src.models import BaseModel, UtcDateTime
from src.utils.text import refuse_nul

from .models import ProjectState
from .schemas import OpsLogRecordRef, OpsLogVersion

Airport = Annotated[
    str,
    Field(pattern=r"^[A-Z]{4}$", description="ICAO location indicator, e.g. TGPY."),
]


#: PostgreSQL cannot store NUL; refused here it is a 422, not a server error.
NoNul = AfterValidator(refuse_nul)
OwnText = Annotated[str, Field(max_length=2000), NoNul]


def _words(max_length: int) -> StringConstraints:
    return StringConstraints(strip_whitespace=True, min_length=1, max_length=max_length)


# --- actions ------------------------------------------------------------------------


class ActionState(str, Enum):
    OPEN = "open"
    IN_PROGRESS = "in_progress"
    DONE = "done"
    DROPPED = "dropped"


class ActionFilter(str, Enum):
    #: Open and in progress: what still has to be done.
    UNFINISHED = "unfinished"
    #: Done and dropped, the latest first.
    FINISHED = "finished"


ExpectedVersion = Annotated[
    OpsLogVersion | None,
    Field(
        description=(
            "Echo the updated_at you read exactly; 409 with the current one when it "
            "was changed since. Omit for an unconditional write."
        ),
    ),
]


class OpsLogActionSource(BaseModel):
    kind: str = Field(min_length=1, max_length=60, pattern=r"^[a-z_]+\.[a-z_]+$")
    id: Annotated[str, Field(min_length=1, max_length=100), NoNul]


class OpsLogActionCreate(BaseModel):
    text: Annotated[str, _words(2000), NoNul]
    #: An active member who may read the log (``GET /opslog/org/people``).
    owner_id: uuid.UUID | None = None
    #: A department or company that does it, never a person's name.
    team: Annotated[str, _words(80), NoNul] | None = None
    #: The last Grenada day to finish it.
    due_on: date | None = None
    #: The record it comes from: an incident, a handover or a daily report.
    source: OpsLogActionSource | None = None


class OpsLogActionUpdate(BaseModel):
    """Only the fields sent change; ``null`` clears one."""

    owner_id: uuid.UUID | None = None
    team: Annotated[str, _words(80), NoNul] | None = None
    due_on: date | None = None
    expected_updated_at: ExpectedVersion = None


class OpsLogActionStart(BaseModel):
    expected_updated_at: ExpectedVersion = None


class OpsLogActionDrop(BaseModel):
    reason: Annotated[str, _words(500), NoNul]
    expected_updated_at: ExpectedVersion = None


class OpsLogActionPublic(BaseModel):
    """An open item of the log with who does it and by when. ``id`` is the entry's."""

    id: str
    log_id: str
    log_name: str
    airport: str | None
    text: str
    location: str | None
    private: bool
    state: ActionState
    owner_id: uuid.UUID | None
    owner_name: str | None
    team: str | None
    due_on: date | None
    #: Unfinished and past its last day.
    late: bool
    #: The record it comes from; null when it comes from the log itself.
    record: OpsLogRecordRef | None
    opened_at: UtcDateTime
    started_at: UtcDateTime | None
    closed_at: UtcDateTime | None
    closed_by_name: str | None
    dropped_reason: str | None
    #: Send it back as ``expected_updated_at`` with your change.
    updated_at: OpsLogVersion


class OpsLogActionPage(BaseModel):
    data: list[OpsLogActionPublic]
    count: int
    #: Unfinished and late actions of the same airport and person.
    unfinished: int
    late: int
    skip: int
    limit: int


class OpsLogPerson(BaseModel):
    id: uuid.UUID
    #: Null when the account has no name to show.
    name: str | None
    #: Whether a private action can be given to them.
    sees_private: bool


class OpsLogPeople(BaseModel):
    """By name. ``left_out`` says how many more there are than ``data`` holds."""

    data: list[OpsLogPerson]
    left_out: int


# --- projects -----------------------------------------------------------------------


class OpsLogProjectCreate(BaseModel):
    name: Annotated[str, _words(120), NoNul]
    airport: Airport | None = None


class OpsLogProjectUpdate(BaseModel):
    """Only the fields sent change. An archived project leaves the report."""

    name: Annotated[str, _words(120), NoNul] | None = None
    archived: bool | None = None


class OpsLogProjectNoteCreate(BaseModel):
    """How the project stands in one week. A second note for a week replaces the
    first in the report; both stay on record."""

    #: Any day of the week; this week when left out.
    week_of: date | None = None
    state: ProjectState
    percent: int = Field(ge=0, le=100)
    next_step: Annotated[str, _words(500), NoNul]
    risk: Annotated[str, _words(500), NoNul] | None = None
    expected_latest_id: str | None = Field(
        default=None,
        max_length=100,
        description=(
            "The id of the project's `latest` note as you read it, null when there "
            "was none. A newer one answers 409. Leave it out for no check."
        ),
    )


class OpsLogProjectNotePublic(BaseModel):
    id: str
    #: The Monday of the week.
    week_of: date
    state: ProjectState
    percent: int
    next_step: str
    risk: str | None
    created_at: UtcDateTime


class OpsLogProjectPublic(BaseModel):
    id: str
    name: str
    airport: str | None
    archived_at: UtcDateTime | None
    latest: OpsLogProjectNotePublic | None


class OpsLogProjectList(BaseModel):
    data: list[OpsLogProjectPublic]


# --- the daily report ---------------------------------------------------------------


class ReportPartState(str, Enum):
    REPORTED = "reported"
    NOT_REPORTED = "not_reported"
    #: It is in the report, but you may not read it.
    HIDDEN = "hidden"


class OpsLogReportLine(BaseModel):
    at: UtcDateTime | None
    text: str
    details: list[str]
    #: The heading the line stands under, for example a log category.
    group: str | None
    person_name: str | None
    late: bool
    #: The record behind the line, as ``(kind, id)``.
    kind: str | None
    id: str | None


class OpsLogReportPart(BaseModel):
    key: str
    title: str
    state: ReportPartState
    #: Why it is not reported or not shown.
    note: str | None
    #: What the part does not hold and why, in words; empty when nothing is missing.
    gaps: list[str]
    #: Everything there was; ``lines`` is capped.
    total: int
    lines: list[OpsLogReportLine]


class OpsLogReportOwn(BaseModel):
    """What the duty manager writes. An empty field reads "not reported"."""

    staffing: OwnText | None = None
    equipment: OwnText | None = None
    works: OwnText | None = None
    remark: OwnText | None = None


class OpsLogReportUpdate(OpsLogReportOwn):
    """Only the fields sent change. ``revision`` is the one you read; another
    person's edit in between is refused with 409."""

    revision: int = Field(ge=1, le=1_000_000)


class OpsLogReportCreate(BaseModel):
    #: The Grenada calendar day, from 2000 on.
    day: date
    airport: Airport | None = None


class OpsLogReportSubmit(BaseModel):
    revision: int = Field(ge=1, le=1_000_000)
    #: Required once the report was sent: why it changes.
    reason: Annotated[str, _words(500), NoNul] | None = None
    seen_key: str | None = Field(
        default=None,
        max_length=64,
        description=(
            "The `seen_key` of the draft you read. 409 when what the system gathers "
            "changed since; a form always sends it."
        ),
    )


class OpsLogReportVersionSummary(BaseModel):
    number: int
    submitted_at: UtcDateTime
    submitted_by_name: str | None
    reason: str | None


class OpsLogReportSummary(BaseModel):
    id: str
    day: date
    airport: str | None
    #: The newest version; null while the report is not sent.
    latest: OpsLogReportVersionSummary | None


class OpsLogReportList(BaseModel):
    """The latest day first."""

    data: list[OpsLogReportSummary]
    #: The airports named on logs and projects; null stands for "none named".
    airports: list[str | None]
    #: Named only on archived ones: earlier days can still be reported.
    past_airports: list[str | None]
    #: Today in Grenada.
    today: date
    skip: int
    limit: int
    has_more: bool


class OpsLogReportContent(BaseModel):
    parts: list[OpsLogReportPart]
    own: OpsLogReportOwn
    #: What was logged after this moment is not in it.
    covers_until: UtcDateTime
    #: False when it was gathered before the day was over.
    whole_day: bool


class OpsLogReportPublic(OpsLogReportSummary):
    #: The version read, the newest by default; null while nothing was sent.
    version: OpsLogReportVersionSummary | None
    content: OpsLogReportContent | None
    versions: list[OpsLogReportVersionSummary]
    #: Entries of the day written or changed after this version was sent.
    entries_since: int


class OpsLogReportDraft(OpsLogReportSummary):
    """The report as it would be sent now."""

    revision: int
    updated_at: UtcDateTime
    updated_by_name: str | None
    #: Why you cannot send it, in words; null when nothing stands in the way.
    cannot_send: str | None
    #: Stands for what the system gathered, without the four own fields. Send it back
    #: with the report, so nothing goes out that you did not see.
    seen_key: str
    content: OpsLogReportContent
