"""API shapes of the inspections domain."""

import uuid
from datetime import UTC, date, datetime
from enum import Enum
from typing import Annotated, Literal, Self

from pydantic import AfterValidator, Field, StringConstraints, model_validator

from src.models import BaseModel, TextInput, UtcDateTime

from .messages import SOLVE_BEFORE_END
from .models import (
    FindingStatus,
    InspectionStatus,
    PlanFrequency,
    Severity,
    SubjectKind,
)
from .schedule import MAX_CLOSE_MINUTES

#: Later dates are refused: the arithmetic of due times would pass the calendar.
MAX_DATE = date(9000, 1, 1)


def _naive_utc(value: datetime) -> datetime:
    if value.year >= MAX_DATE.year or value.year < 1900:
        raise ValueError("That date is out of range")
    return value.astimezone(UTC).replace(tzinfo=None) if value.tzinfo else value


InputTime = Annotated[UtcDateTime, AfterValidator(_naive_utc)]
Key = Annotated[str, StringConstraints(pattern=r"^[a-z0-9_-]{1,40}$")]
ClientKey = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
]
#: A ``client_key`` that was shown, or "" when there was none.
SeenKey = Annotated[str, StringConstraints(strip_whitespace=True, max_length=100)]
Name = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
]
Title = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
]
LongText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=4000)]
Reason = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)
]
Place = Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)]
ClockTime = Annotated[str, StringConstraints(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")]
Latitude = Annotated[float, Field(ge=-90, le=90)]
Longitude = Annotated[float, Field(ge=-180, le=180)]
Measure = Annotated[float, Field(ge=-1e12, le=1e12)]


class AnswerKind(str, Enum):
    PASS_FAIL = "pass_fail"
    NUMBER = "number"
    TEXT = "text"
    CHOICE = "choice"


class Evidence(str, Enum):
    """When an answer must carry a photo or a note."""

    NEVER = "never"
    ON_FAIL = "on_fail"
    ALWAYS = "always"


class AnswerResult(str, Enum):
    PASS = "pass"
    FAIL = "fail"
    NOT_APPLICABLE = "not_applicable"
    #: The inspector could not check the point; ``note`` says why.
    NOT_CHECKED = "not_checked"


class Choice(TextInput):
    value: str = Field(min_length=1, max_length=80)
    fails: bool = False


class Criterion(TextInput):
    key: Key
    label: Title
    guidance: LongText = ""
    kind: AnswerKind
    required: bool = True
    min_value: Measure | None = None
    max_value: Measure | None = None
    unit: str | None = Field(default=None, max_length=20)
    choices: list[Choice] = Field(default_factory=list, max_length=30)
    require_photo: Evidence = Evidence.NEVER
    require_note: Evidence = Evidence.NEVER
    #: Without this the point cannot be answered ``not_applicable``.
    allow_not_applicable: bool = False
    #: Needed at publishing on every point that can fail; no level is assumed.
    severity: Severity | None = None
    #: What the finding is called, said as the fault. Needed at publishing too.
    fault_label: Title | None = None

    @property
    def can_fail(self) -> bool:
        if self.kind is AnswerKind.NUMBER:
            return self.min_value is not None or self.max_value is not None
        if self.kind is AnswerKind.CHOICE:
            return any(choice.fails for choice in self.choices)
        return self.kind is AnswerKind.PASS_FAIL

    @model_validator(mode="after")
    def _fits_its_kind(self) -> Self:
        if self.kind is AnswerKind.CHOICE and not self.choices:
            raise ValueError("A choice criterion needs choices")
        if len({c.value for c in self.choices}) != len(self.choices):
            raise ValueError("Choices must differ")
        if (
            self.min_value is not None
            and self.max_value is not None
            and self.min_value > self.max_value
        ):
            raise ValueError("min_value is above max_value")
        return self


class Section(TextInput):
    key: Key
    title: Title
    criteria: list[Criterion] = Field(min_length=1, max_length=100)


def _unique_keys(sections: list[Section]) -> list[Section]:
    for keys in (
        [s.key for s in sections],
        [c.key for s in sections for c in s.criteria],
    ):
        if len(set(keys)) != len(keys):
            raise ValueError("Section and criterion keys must each be unique")
    return sections


Sections = Annotated[
    list[Section], Field(min_length=1, max_length=30), AfterValidator(_unique_keys)
]


class TemplateCreate(TextInput):
    name: Name
    description: LongText = ""
    sections: Sections


class TemplateEdited(BaseModel):
    """The content that was on the screen when the editing began: the draft, or the
    published version where there was no draft."""

    version: int = Field(ge=1)
    revision: int = Field(ge=1)


class TemplateDraftUpdate(TextInput):
    name: Name | None = None
    description: LongText | None = None
    sections: Sections
    based_on: TemplateEdited | None = Field(
        default=None,
        description=(
            "Refuses the save (409 `draft_changed`) when what is there now is not "
            "this version and revision. Without it the save replaces whatever is there."
        ),
    )


class TemplatePublish(BaseModel):
    """The draft that was reviewed."""

    version: int = Field(ge=1)
    revision: int = Field(ge=1)


class VersionContent(BaseModel):
    version: int
    revision: int
    sections: list[Section]
    published_at: UtcDateTime | None = None


class TemplatePublic(BaseModel):
    id: str
    name: str
    description: str
    published_version: int | None
    has_draft: bool


class TemplateDetail(TemplatePublic):
    published: VersionContent | None
    draft: VersionContent | None


class TemplateList(BaseModel):
    data: list[TemplatePublic]
    count: int


def _different_times(times: list[str]) -> list[str]:
    if len(set(times)) != len(times):
        raise ValueError("A time is entered twice")
    return times


class PlanCreate(TextInput):
    template_id: str = Field(max_length=40)
    name: Name | None = Field(
        default=None, description="Defaults to the checklist name and location."
    )
    location: Place | None = None
    assignee_user_id: uuid.UUID | None = None
    frequency: PlanFrequency
    times: Annotated[list[ClockTime], AfterValidator(_different_times)] = Field(
        min_length=1, max_length=12
    )
    weekdays: list[Annotated[int, Field(ge=0, le=6)]] = Field(
        default_factory=list, max_length=7
    )
    month_day: int | None = Field(default=None, ge=1, le=31)
    grace_minutes: int = Field(default=60, ge=0, le=MAX_CLOSE_MINUTES)
    close_minutes: int = Field(default=240, ge=1, le=MAX_CLOSE_MINUTES)


class PlanUpdate(TextInput):
    """Only the fields sent change. ``active`` false pauses the plan."""

    state_key: str | None = Field(
        default=None, max_length=64, description="The state_key of the plan as shown"
    )
    name: Name | None = None
    location: Place | None = None
    assignee_user_id: uuid.UUID | None = None
    frequency: PlanFrequency | None = None
    times: Annotated[list[ClockTime], AfterValidator(_different_times)] | None = Field(
        default=None, min_length=1, max_length=12
    )
    weekdays: list[Annotated[int, Field(ge=0, le=6)]] | None = Field(
        default=None, max_length=7
    )
    month_day: int | None = Field(default=None, ge=1, le=31)
    grace_minutes: int | None = Field(default=None, ge=0, le=MAX_CLOSE_MINUTES)
    close_minutes: int | None = Field(default=None, ge=1, le=MAX_CLOSE_MINUTES)
    active: bool | None = None


class PlanPublic(BaseModel):
    id: str
    template_id: str
    name: str
    location: str | None
    assignee_user_id: uuid.UUID | None
    frequency: PlanFrequency
    times: list[str]
    weekdays: list[int]
    month_day: int | None
    grace_minutes: int
    close_minutes: int
    active: bool
    state_key: str = ""


class PlanList(BaseModel):
    data: list[PlanPublic]
    count: int


class Subject(TextInput):
    """What was inspected. For ``person_work`` keep only a work reference (for
    example a staff number) and a name; readers without ``inspections.persons.read``
    who did not start the inspection see the kind alone."""

    kind: SubjectKind
    reference: str | None = Field(default=None, max_length=80)
    name: str | None = Field(default=None, max_length=120)


class InspectionStart(TextInput):
    #: The phone's key for this start; sending it again returns the same inspection.
    client_key: ClientKey
    template_id: str = Field(max_length=40)
    #: The version the phone showed. It must have been published when the phone
    #: started (``client_started_at``, else now).
    template_version: int = Field(ge=1)
    plan_id: str | None = Field(default=None, max_length=40)
    due_at: InputTime | None = None
    client_started_at: InputTime | None = None
    subject: Subject | None = None
    location: Place | None = None
    latitude: Latitude | None = None
    longitude: Longitude | None = None

    @model_validator(mode="after")
    def _occurrence_is_whole(self) -> Self:
        if (self.plan_id is None) != (self.due_at is None):
            raise ValueError("Send plan_id and due_at together, or neither")
        # Everybody who reads the plan sees its name and place, which can say who it is.
        if (
            self.plan_id
            and self.subject
            and self.subject.kind is SubjectKind.PERSON_WORK
        ):
            raise ValueError("A planned round is not about a person's work")
        return self


class AnswerSend(TextInput):
    #: The idempotency key of this one answer.
    client_key: ClientKey
    criterion_key: Key
    #: The phone's time: evidence, and the order of answers to one criterion.
    client_time: InputTime
    result: AnswerResult | None = None
    number: Measure | None = None
    text: LongText | None = None
    choice: str | None = Field(default=None, max_length=80)
    note: LongText | None = None
    photo_ids: list[uuid.UUID] = Field(default_factory=list, max_length=10)
    #: The rest belongs to a failing answer only.
    severity: Severity | None = None
    #: Needed when ``severity`` is below the level of the point.
    severity_reason: Reason | None = None
    immediate_action: LongText | None = None
    location: Place | None = None
    latitude: Latitude | None = None
    longitude: Longitude | None = None
    #: Make the finding now. A critical fault does so without it.
    raise_now: bool = False
    #: The fault is one already recorded: no new finding.
    known_finding_id: str | None = Field(default=None, max_length=40)
    seen_key: SeenKey | None = Field(
        default=None,
        description=(
            "The client_key of the answer that the sender saw at this point, empty "
            "when it had none. Refuses this one (409 `newer_answer`) when another "
            "answer counts now. Leave it out for answers that waited offline."
        ),
    )
    seen_faults: list[ClientKey] = Field(
        default_factory=list,
        max_length=100,
        description=(
            "The client_key of each answer with `needs_decision` that the sender saw "
            "at this point. This answer then decides about them."
        ),
    )


class AnswerPublic(BaseModel):
    id: str
    client_key: str
    #: A newer answer to the same point wins over this one.
    replaced: bool
    criterion_key: str
    result: AnswerResult
    number: float | None
    text: str | None
    choice: str | None
    note: str | None
    photo_ids: list[str]
    severity: Severity | None
    severity_reason: str | None
    immediate_action: str | None
    location: str | None
    latitude: float | None
    longitude: float | None
    raise_now: bool
    known_finding_id: str | None
    answered_by: uuid.UUID | None = Field(
        description=(
            "Null for somebody else's answer in an inspection of a person's work that "
            "the caller may not read about; its words, place, photos and level are "
            "left out too."
        )
    )
    answered_by_name: str | None = None
    client_time: UtcDateTime
    received_at: UtcDateTime
    seen_key: str | None = Field(
        default=None,
        description=(
            "The client_key of the answer that the sender saw and replaced, empty for "
            "none, null when the sender did not say. It explains why an answer with a "
            "later time can be replaced."
        ),
    )
    seen_faults: list[str] = Field(
        default_factory=list, description="The faults the sender saw and decided about."
    )
    needs_decision: bool = Field(
        default=False,
        description=(
            "A fault behind the answer that counts, which nobody who saw it has "
            "answered. The inspection cannot be finished before somebody does."
        ),
    )


class PauseChange(BaseModel):
    paused: bool


class FinishInspection(TextInput):
    #: The name the inspector types to sign.
    signature_name: Name
    #: ``client_key`` of every current answer the signer saw.
    answer_keys: list[ClientKey] = Field(max_length=3000)
    client_finished_at: InputTime | None = None


class CorrectionCreate(TextInput):
    client_key: ClientKey
    criterion_key: Key | None = None
    text: Reason


class CorrectionPublic(BaseModel):
    id: str
    criterion_key: str | None
    text: str
    created_by: uuid.UUID
    created_by_name: str | None = None
    created_at: UtcDateTime


class SolveBefore(TextInput):
    """1, 7 or 30 days from the day it was raised, or a date. Neither keeps the
    default of the severity."""

    solve_before: date | None = Field(default=None, lt=SOLVE_BEFORE_END)
    solve_within_days: Literal[1, 7, 30] | None = None

    @model_validator(mode="after")
    def _one_way(self) -> Self:
        if self.solve_before is not None and self.solve_within_days is not None:
            raise ValueError("Send solve_before or solve_within_days, not both")
        return self


class FindingCreate(SolveBefore):
    #: The phone's key; sending it again returns the same finding.
    client_key: ClientKey
    title: Title
    description: LongText = ""
    severity: Severity
    inspection_id: str | None = Field(default=None, max_length=40)
    location: Place | None = None
    latitude: Latitude | None = None
    longitude: Longitude | None = None
    immediate_action: LongText | None = None
    photo_ids: list[uuid.UUID] = Field(default_factory=list, max_length=10)


class FindingUpdate(SolveBefore):
    """Only the fields sent change; a solved or accepted finding takes none."""

    title: Title | None = None
    description: LongText | None = None
    severity: Severity | None = None
    #: Needed to lower the severity.
    severity_reason: Reason | None = None
    #: Added to what the finding has; nothing is taken away.
    photo_ids: list[uuid.UUID] | None = Field(default=None, max_length=10)
    location: Place | None = None
    immediate_action: LongText | None = None


class FindingCheck(TextInput):
    """What a person saw. With ``state_key`` it is refused once the finding changed."""

    note: Reason
    state_key: str | None = Field(
        default=None,
        max_length=64,
        description="The `state_key` of the finding the person looked at",
    )


class FindingNotSolved(FindingCheck):
    pass


class FindingSolve(FindingCheck):
    pass


class FindingAccept(TextInput):
    reason: Reason


class FindingPublic(BaseModel):
    id: str
    inspection_id: str | None
    criterion_key: str | None
    title: str
    description: str
    severity: Severity
    status: FindingStatus
    location: str | None
    latitude: float | None
    longitude: float | None
    immediate_action: str | None
    photo_ids: list[str]
    raised_by: uuid.UUID
    raised_by_name: str | None = None
    raised_at: UtcDateTime
    age_days: int
    solve_before: date
    work_order_id: str | None
    work_order_number: str | None
    #: ``refused``: no work order exists; ``work_order_reason`` says why and it
    #: can be asked for again.
    work_order_status: str | None
    work_order_reason: str | None
    #: Who did the repair, when work orders names them; they cannot solve it.
    work_order_repaired_by: uuid.UUID | None
    work_order_repaired_by_name: str | None = None
    #: Who has the order now, a member or a team. Null for a caller who may not read
    #: work orders; ``work_order_taken`` still says that somebody has it.
    work_order_assigned_to: uuid.UUID | None
    work_order_assigned_to_name: str | None = None
    work_order_team: str | None
    work_order_taken: bool
    #: The work is reported done and a person has not yet checked it.
    awaiting_check: bool
    #: What the signed-in person can record from this state. Told where a finding is
    #: read; the answer to a change leaves both false.
    can_solve: bool = False
    can_mark_not_solved: bool = False
    #: Solved while the order was not reported done: nobody knows who did the work.
    repairer_unknown: bool
    #: Work orders said later that whoever marked it solved also did the repair.
    closed_by_repairer: bool
    severity_lowered_from: Severity | None
    severity_lowered_by: uuid.UUID | None
    severity_lowered_at: UtcDateTime | None
    severity_lower_reason: str | None
    safety_case_id: str | None
    safety_case_reference: str | None
    closed_by: uuid.UUID | None
    closed_by_name: str | None = None
    closed_at: UtcDateTime | None
    closing_note: str | None
    state_key: str = Field(
        description="Another one after every change that matters to a check. Send it "
        "back with `solve` and `not-solved`"
    )


class SeverityCounts(BaseModel):
    critical: int = 0
    high: int = 0
    medium: int = 0
    low: int = 0


class PlaceCount(BaseModel):
    location: str | None
    count: int


class FindingPage(BaseModel):
    data: list[FindingPublic]
    count: int
    #: Unsolved findings of the organisation by severity, whatever the filters.
    by_severity: SeverityCounts
    #: The same findings by place, most first; ``location`` null for those without one.
    by_place: list[PlaceCount]


class InspectionPublic(BaseModel):
    id: str
    template_id: str
    template_name: str
    version: int
    status: InspectionStatus
    plan_id: str | None
    due_at: UtcDateTime | None
    subject: Subject | None
    location: str | None
    latitude: float | None
    longitude: float | None
    started_by: uuid.UUID
    started_by_name: str | None = None
    started_at: UtcDateTime
    client_started_at: UtcDateTime | None
    finished_by: uuid.UUID | None
    finished_by_name: str | None = None
    finished_at: UtcDateTime | None
    signature_name: str | None
    #: ``pass`` or ``fail``; unset until finished.
    #: A finished inspection with points not checked, or nothing judged, has none.
    result: AnswerResult | None
    not_answered: int | None
    not_applicable: int | None
    not_checked: int | None
    failed_count: int | None
    client_finished_at: UtcDateTime | None
    #: Done in time by the phone, arrived after ``late_after``.
    received_late: bool


class OpenFinding(BaseModel):
    criterion_key: str
    finding_id: str
    title: str
    raised_at: UtcDateTime
    work_order_number: str | None


class InspectionDetail(InspectionPublic):
    sections: list[Section]
    answers: list[AnswerPublic]
    replaced_answers: list[AnswerPublic]
    findings: list[FindingPublic]
    corrections: list[CorrectionPublic]
    #: Unsolved faults of this checklist at this place, from earlier rounds.
    open_findings: list[OpenFinding]


class InspectionPage(BaseModel):
    data: list[InspectionPublic]
    count: int


class OccurrenceState(str, Enum):
    UPCOMING = "upcoming"
    DUE = "due"
    LATE = "late"
    MISSED = "missed"
    UNDER_WAY = "under_way"
    DONE = "done"


class Occurrence(BaseModel):
    plan_id: str
    name: str
    template_id: str
    template_name: str
    location: str | None
    assignee_user_id: uuid.UUID | None
    assignee_name: str | None = None
    due_at: UtcDateTime
    earliest_start_at: UtcDateTime
    late_after: UtcDateTime
    missed_after: UtcDateTime
    state: OccurrenceState
    #: Under way or done after ``late_after``.
    overdue: bool
    #: Not started on the phone before ``missed_after``; it stays so.
    missed: bool
    #: Started, past ``missed_after`` and never finished.
    unfinished: bool
    received_late: bool
    inspection_id: str | None


class AdHocInspection(BaseModel):
    inspection_id: str
    template_id: str
    template_name: str
    location: str | None
    state: OccurrenceState
    started_by: uuid.UUID
    started_by_name: str | None = None
    started_at: UtcDateTime


class Today(BaseModel):
    day: date
    occurrences: list[Occurrence]
    ad_hoc: list[AdHocInspection]


class OccurrenceList(BaseModel):
    occurrences: list[Occurrence]


class InspectionMe(BaseModel):
    user_id: uuid.UUID
    can: list[str] = Field(description="The permission keys of this product you hold")


class PlanAssigneeRole(str, Enum):
    INSPECTOR = "inspector"
    #: Also sets up checklists and plans; an administrator of the organisation too.
    SUPERVISOR = "supervisor"


class PlanAssignee(BaseModel):
    user_id: uuid.UUID
    name: str | None
    role: PlanAssigneeRole


class PlanAssigneeList(BaseModel):
    data: list[PlanAssignee]


class PlaceList(BaseModel):
    data: list[str]


class CriterionResult(BaseModel):
    #: The first day of the month, Grenada time.
    month: date
    criterion_key: str
    answered: int
    failed: int


class CriterionResults(BaseModel):
    template_id: str
    data: list[CriterionResult]


class Needed(BaseModel):
    criterion_key: str
    needs: Literal["answer", "photo", "note", "decision"]


class InspectionConflict(BaseModel):
    """A 409. ``code`` says which; the other fields belong to that code."""

    detail: str
    code: str | None = None
    #: ``already_started``
    inspection_id: str | None = None
    started_by: uuid.UUID | None = None
    #: ``still_needed``
    needed: list[Needed] | None = None
    #: ``version_changed`` and ``draft_changed``
    version: int | None = None
    #: ``draft_changed``
    revision: int | None = None
    points_added: int | None = None
    points_removed: int | None = None
