"""Inspection tables (ADR-0067, main database, ``inspections`` schema).

Every table carries ``organisation_id``; child tables point at their parent with a
composite key that includes it. A template version's checklist is one JSONB
document: it never changes once published, so an inspection keeps the version it
started with. Answers are append-only. User ids carry no foreign key. Datetimes
are naive UTC.
"""

import secrets
import uuid
from datetime import date, datetime, timedelta
from enum import Enum
from typing import Any

import sqlalchemy as sa
from sqlalchemy import String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, aliased, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now

SCHEMA = "inspections"
#: How far a phone's clock may differ from ours before we stop believing it.
CLOCK_SLACK = timedelta(minutes=5)


class VersionStatus(str, Enum):
    DRAFT = "draft"
    PUBLISHED = "published"
    RETIRED = "retired"


class InspectionStatus(str, Enum):
    IN_PROGRESS = "in_progress"
    PAUSED = "paused"
    FINISHED = "finished"


class FindingStatus(str, Enum):
    OPEN = "open"
    WORK_ORDERED = "work_ordered"
    SOLVED = "solved"
    ACCEPTED = "accepted"


class Severity(str, Enum):
    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"
    CRITICAL = "critical"


class PlanFrequency(str, Enum):
    DAILY = "daily"
    WEEKLY = "weekly"
    MONTHLY = "monthly"


class SubjectKind(str, Enum):
    PLACE = "place"
    ASSET = "asset"
    VEHICLE = "vehicle"
    CONTRACTOR = "contractor"
    #: A person's work. Who it is about is shown only to ``inspections.persons.read``
    #: and to the inspector who started the inspection.
    PERSON_WORK = "person_work"


def new_id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(8)}"


def _organisation() -> Mapped[str]:
    return mapped_column(
        String(100), sa.ForeignKey("org.organisation.id", ondelete="CASCADE")
    )


def _parent(column: str, table: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        [column, "organisation_id"],
        [f"{SCHEMA}.{table}.id", f"{SCHEMA}.{table}.organisation_id"],
        ondelete="CASCADE",
    )


def _one_of(column: str, enum: type[Enum]) -> sa.CheckConstraint:
    values = ", ".join(f"'{member.value}'" for member in enum)
    return sa.CheckConstraint(f"{column} IN ({values})", name=column)


class Template(Base):
    __tablename__ = "template"
    __table_args__ = (
        sa.UniqueConstraint("id", "organisation_id"),
        sa.Index("template_organisation_idx", "organisation_id", "name"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(40), primary_key=True, default=lambda: new_id("itp")
    )
    organisation_id: Mapped[str] = _organisation()
    name: Mapped[str] = mapped_column(String(120))
    description: Mapped[str] = mapped_column(Text, default="")
    created_by: Mapped[uuid.UUID]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class TemplateVersion(Base):
    __tablename__ = "template_version"
    __table_args__ = (
        _parent("template_id", "template"),
        _one_of("status", VersionStatus),
        sa.UniqueConstraint("id", "organisation_id"),
        sa.UniqueConstraint("template_id", "number"),
        sa.Index(
            "template_version_one_draft_key",
            "template_id",
            unique=True,
            postgresql_where=sa.text("status = 'draft'"),
        ),
        sa.Index(
            "template_version_one_published_key",
            "template_id",
            unique=True,
            postgresql_where=sa.text("status = 'published'"),
        ),
        sa.Index("template_version_organisation_idx", "organisation_id"),
        sa.Index("template_version_template_idx", "template_id", "organisation_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(40), primary_key=True, default=lambda: new_id("itv")
    )
    organisation_id: Mapped[str] = _organisation()
    template_id: Mapped[str] = mapped_column(String(40))
    number: Mapped[int]
    status: Mapped[str] = mapped_column(String(10), default=VersionStatus.DRAFT.value)
    #: ``[{"key", "title", "criteria": [...]}]``, shaped by ``schemas.Section``.
    sections: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)
    #: Counts the saves of a draft, so publishing names what was reviewed.
    revision: Mapped[int] = mapped_column(default=1)
    published_by: Mapped[uuid.UUID | None]
    published_at: Mapped[datetime | None]


class Plan(Base):
    __tablename__ = "plan"
    __table_args__ = (
        _parent("template_id", "template"),
        _one_of("frequency", PlanFrequency),
        sa.UniqueConstraint("id", "organisation_id"),
        sa.Index("plan_organisation_idx", "organisation_id"),
        sa.Index("plan_template_idx", "template_id", "organisation_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(40), primary_key=True, default=lambda: new_id("ipl")
    )
    organisation_id: Mapped[str] = _organisation()
    template_id: Mapped[str] = mapped_column(String(40))
    name: Mapped[str] = mapped_column(String(120))
    location: Mapped[str | None] = mapped_column(String(200))
    assignee_user_id: Mapped[uuid.UUID | None]
    frequency: Mapped[str] = mapped_column(String(10))
    #: Grenada wall-clock times, ``["06:00", "17:00"]``.
    times: Mapped[list[str]] = mapped_column(JSONB)
    #: 0 is Monday; used when weekly.
    weekdays: Mapped[list[int]] = mapped_column(JSONB)
    #: Used when monthly; a shorter month takes its last day.
    month_day: Mapped[int | None]
    grace_minutes: Mapped[int]
    close_minutes: Mapped[int]
    active: Mapped[bool] = mapped_column(default=True)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class PlanPeriod(Base):
    """A stretch of time a plan ran with one schedule. Pausing ends it; resuming or
    changing the schedule starts another, so past due and missed times stay as
    they were."""

    __tablename__ = "plan_period"
    __table_args__ = (
        _parent("plan_id", "plan"),
        sa.Index("plan_period_plan_idx", "plan_id", "organisation_id", "starts_at"),
        sa.Index("plan_period_organisation_idx", "organisation_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    organisation_id: Mapped[str] = _organisation()
    plan_id: Mapped[str] = mapped_column(String(40))
    starts_at: Mapped[datetime]
    ends_at: Mapped[datetime | None]
    schedule: Mapped[dict[str, Any]] = mapped_column(JSONB)


class Inspection(Base):
    __tablename__ = "inspection"
    __table_args__ = (
        _parent("template_id", "template"),
        _parent("template_version_id", "template_version"),
        _parent("plan_id", "plan"),
        _one_of("status", InspectionStatus),
        _one_of("subject_kind", SubjectKind),
        sa.UniqueConstraint("id", "organisation_id"),
        sa.UniqueConstraint("organisation_id", "client_key"),
        sa.UniqueConstraint("plan_id", "due_at"),
        sa.Index("inspection_history_idx", "organisation_id", "started_at"),
        sa.Index(
            "inspection_template_idx", "template_id", "organisation_id", "started_at"
        ),
        sa.Index("inspection_due_idx", "organisation_id", "due_at"),
        sa.Index("inspection_subject_idx", "organisation_id", "subject_reference"),
        sa.Index("inspection_plan_idx", "plan_id", "organisation_id"),
        sa.Index("inspection_version_idx", "template_version_id", "organisation_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(40), primary_key=True, default=lambda: new_id("ins")
    )
    organisation_id: Mapped[str] = _organisation()
    client_key: Mapped[str] = mapped_column(String(100))
    template_id: Mapped[str] = mapped_column(String(40))
    template_version_id: Mapped[str] = mapped_column(String(40))
    plan_id: Mapped[str | None] = mapped_column(String(40))
    due_at: Mapped[datetime | None]
    late_after: Mapped[datetime | None]
    missed_after: Mapped[datetime | None]
    status: Mapped[str] = mapped_column(
        String(12), default=InspectionStatus.IN_PROGRESS.value
    )
    subject_kind: Mapped[str | None] = mapped_column(String(12))
    subject_reference: Mapped[str | None] = mapped_column(String(80))
    subject_name: Mapped[str | None] = mapped_column(String(120))
    location: Mapped[str | None] = mapped_column(String(200))
    latitude: Mapped[float | None]
    longitude: Mapped[float | None]
    started_by: Mapped[uuid.UUID]
    started_at: Mapped[datetime] = mapped_column(default=utc_now)
    #: The phone's time: evidence only.
    client_started_at: Mapped[datetime | None]
    finished_by: Mapped[uuid.UUID | None]
    finished_at: Mapped[datetime | None]
    signature_name: Mapped[str | None] = mapped_column(String(120))
    passed: Mapped[bool | None]
    #: Points left out, counted at the finish.
    not_answered: Mapped[int | None]
    not_applicable: Mapped[int | None]
    not_checked: Mapped[int | None]
    failed_count: Mapped[int | None]
    #: The times lateness is judged by: the phone's when plausible, else arrival.
    began_at: Mapped[datetime]
    ended_at: Mapped[datetime | None]
    client_finished_at: Mapped[datetime | None]


class Answer(Base):
    """One thing a phone said. The current answer of a criterion is the newest by
    ``ANSWERED``, then by arrival, of those that ``STANDS`` leaves; the others stay
    readable."""

    __tablename__ = "answer"
    __table_args__ = (
        _parent("inspection_id", "inspection"),
        sa.UniqueConstraint("organisation_id", "client_key"),
        sa.Index(
            "answer_current_idx",
            "inspection_id",
            "organisation_id",
            "criterion_key",
            "client_time",
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(40), primary_key=True, default=lambda: new_id("ian")
    )
    organisation_id: Mapped[str] = _organisation()
    inspection_id: Mapped[str] = mapped_column(String(40))
    criterion_key: Mapped[str] = mapped_column(String(40))
    client_key: Mapped[str] = mapped_column(String(100))
    request_hash: Mapped[str] = mapped_column(String(64))
    #: ``pass``, ``fail``, ``not_applicable`` or ``not_checked`` (note says why).
    result: Mapped[str] = mapped_column(String(16))
    number: Mapped[float | None]
    text: Mapped[str | None] = mapped_column(Text)
    choice: Mapped[str | None] = mapped_column(String(80))
    note: Mapped[str | None] = mapped_column(Text)
    photo_ids: Mapped[list[str]] = mapped_column(JSONB)
    severity: Mapped[str | None] = mapped_column(String(10))
    severity_reason: Mapped[str | None] = mapped_column(Text)
    immediate_action: Mapped[str | None] = mapped_column(Text)
    location: Mapped[str | None] = mapped_column(String(200))
    latitude: Mapped[float | None]
    longitude: Mapped[float | None]
    raise_now: Mapped[bool] = mapped_column(default=False)
    known_finding_id: Mapped[str | None] = mapped_column(String(40))
    answered_by: Mapped[uuid.UUID]
    #: The ``client_key`` of the answer the sender saw at this point, "" for none;
    #: null when the sender did not say.
    seen_key: Mapped[str | None] = mapped_column(String(100))
    #: The ``client_key`` of each fault behind that answer that the sender saw too.
    seen_faults: Mapped[list[str]] = mapped_column(JSONB, server_default="[]")
    client_time: Mapped[datetime]
    received_at: Mapped[datetime] = mapped_column(default=utc_now)


#: The time that orders the answers of a point: the phone's, or the arrival when the
#: phone's clock ran ahead. Such a clock would win over every later answer.
ANSWERED = sa.case(
    (Answer.client_time > Answer.received_at + CLOCK_SLACK, Answer.received_at),
    else_=Answer.client_time,
)

_over, _seen = aliased(Answer), aliased(Answer)


def _names(key: Any) -> sa.ColumnElement[bool]:
    return sa.or_(_over.seen_key == key, _over.seen_faults.has_key(key))


_same_point = (
    _over.inspection_id == Answer.inspection_id,
    _over.criterion_key == Answer.criterion_key,
    # Never by itself: an answer that strikes itself out would leave the point empty.
    _over.id != Answer.id,
)
#: Whether an answer can still count. One that names the answers its sender saw takes
#: the place of those and of all that had arrived before them, whatever the clocks
#: say. Every other pair is compared by time.
STANDS = ~(
    sa.exists()
    .where(
        *_same_point,
        _seen.inspection_id == _over.inspection_id,
        _seen.criterion_key == _over.criterion_key,
        _names(_seen.client_key),
        _seen.received_at >= Answer.received_at,
    )
    .correlate(Answer)
)
#: A fault that no later answer names. When another answer counts at its point, that
#: may be only because of a clock, so a person has to decide before anybody signs.
UNANSWERED_FAULT = sa.and_(
    Answer.result == "fail",
    ~sa.exists().where(*_same_point, _names(Answer.client_key)).correlate(Answer),
)


class Correction(Base):
    __tablename__ = "correction"
    __table_args__ = (
        _parent("inspection_id", "inspection"),
        sa.UniqueConstraint("organisation_id", "client_key"),
        sa.Index(
            "correction_inspection_idx",
            "inspection_id",
            "organisation_id",
            "created_at",
        ),
        sa.Index("correction_organisation_idx", "organisation_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(40), primary_key=True, default=lambda: new_id("icr")
    )
    organisation_id: Mapped[str] = _organisation()
    inspection_id: Mapped[str] = mapped_column(String(40))
    criterion_key: Mapped[str | None] = mapped_column(String(40))
    client_key: Mapped[str] = mapped_column(String(100))
    text: Mapped[str] = mapped_column(Text)
    created_by: Mapped[uuid.UUID]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class Finding(Base):
    __tablename__ = "finding"
    __table_args__ = (
        _parent("inspection_id", "inspection"),
        _one_of("status", FindingStatus),
        _one_of("severity", Severity),
        #: The words of another module, so the shape is checked and not the list.
        sa.CheckConstraint("work_order_status ~ '^[a-z_]+$'", name="work_order_status"),
        sa.UniqueConstraint("id", "organisation_id"),
        # A point that fails again after its finding was closed gets a new one.
        sa.Index(
            "finding_point_key",
            "inspection_id",
            "criterion_key",
            unique=True,
            postgresql_where=sa.text("status IN ('open', 'work_ordered')"),
        ),
        sa.UniqueConstraint("organisation_id", "client_key"),
        sa.Index("finding_open_idx", "organisation_id", "status", "raised_at"),
        sa.Index("finding_inspection_idx", "inspection_id", "organisation_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(40), primary_key=True, default=lambda: new_id("ifn")
    )
    organisation_id: Mapped[str] = _organisation()
    inspection_id: Mapped[str | None] = mapped_column(String(40))
    criterion_key: Mapped[str | None] = mapped_column(String(40))
    #: Of a finding raised by hand, so a phone can send it again.
    client_key: Mapped[str | None] = mapped_column(String(100))
    request_hash: Mapped[str | None] = mapped_column(String(64))
    severity_lowered_from: Mapped[str | None] = mapped_column(String(10))
    severity_lowered_by: Mapped[uuid.UUID | None]
    severity_lowered_at: Mapped[datetime | None]
    severity_lower_reason: Mapped[str | None] = mapped_column(Text)
    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    severity: Mapped[str] = mapped_column(String(10))
    location: Mapped[str | None] = mapped_column(String(200))
    latitude: Mapped[float | None]
    longitude: Mapped[float | None]
    immediate_action: Mapped[str | None] = mapped_column(Text)
    photo_ids: Mapped[list[str]] = mapped_column(JSONB, default=list)
    status: Mapped[str] = mapped_column(String(14), default=FindingStatus.OPEN.value)
    raised_by: Mapped[uuid.UUID]
    raised_at: Mapped[datetime] = mapped_column(default=utc_now)
    #: Kept from ``workorders.changed``; no key into that module.
    work_order_id: Mapped[str | None] = mapped_column(String(100))
    work_order_number: Mapped[str | None] = mapped_column(String(40))
    work_order_status: Mapped[str | None] = mapped_column(String(20))
    work_order_reason: Mapped[str | None] = mapped_column(Text)
    #: The highest ``version`` heard; an older message changes nothing.
    work_order_version: Mapped[int | None]
    #: The request the next answer must name.
    work_order_request_id: Mapped[str | None] = mapped_column(String(40))
    #: How many were asked for; the newest request carries this number.
    work_order_requests: Mapped[int] = mapped_column(default=0)
    #: Rises with every change its order has to hear of, once an order was asked for.
    work_order_changes: Mapped[int] = mapped_column(default=0, server_default="0")
    #: A request given up before its order was heard of: somebody may still do it.
    work_order_unheard_id: Mapped[str | None] = mapped_column(String(40))
    #: The request and last version remembered after reopening a finding.
    previous_order_request_id: Mapped[str | None] = mapped_column(String(40))
    previous_order_version: Mapped[int | None]
    work_order_repaired_by: Mapped[uuid.UUID | None]
    #: Who has the order now: one member, one team or nobody.
    work_order_assigned_to: Mapped[uuid.UUID | None]
    work_order_team: Mapped[str | None] = mapped_column(String(100))
    #: Solved before the work was reported done. News that names who did it settles it.
    repairer_unknown: Mapped[bool] = mapped_column(
        default=False, server_default=sa.false()
    )
    #: A person's choice; without one the severity decides.
    solve_before: Mapped[date | None]
    #: The place for a later link to a safety case; nothing writes it yet.
    safety_case_id: Mapped[str | None] = mapped_column(String(100))
    safety_case_reference: Mapped[str | None] = mapped_column(String(40))
    closed_by: Mapped[uuid.UUID | None]
    closed_at: Mapped[datetime | None]
    closing_note: Mapped[str | None] = mapped_column(Text)


class Photo(Base):
    """An upload a record names, so storage's sweep keeps it."""

    __tablename__ = "photo"
    __table_args__ = (
        sa.UniqueConstraint("organisation_id", "file_id"),
        sa.Index("photo_file_idx", "file_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    organisation_id: Mapped[str] = _organisation()
    file_id: Mapped[uuid.UUID]
