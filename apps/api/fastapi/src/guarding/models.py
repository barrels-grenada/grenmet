"""Security shift tables (main database, ``guarding`` schema).

A duty (somebody at a post), a round and a report stand on their own with their airport
and times. A shift is a window over them, so nothing is lost when nobody started one.
Account ids carry no foreign key: names leave with their accounts and the record stays.
Datetimes are naive UTC.
"""

import uuid
from datetime import datetime
from enum import Enum
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now

SCHEMA = "guarding"


class GuardReportKind(str, Enum):
    """What a report is about, in general words. Several are the counts that
    S.R.O. 9 of 2026, reg. 44, asks an aerodrome operator to keep."""

    PROHIBITED_ITEM = "prohibited_item"
    UNATTENDED_ITEM = "unattended_item"
    SUSPECTED_DEVICE = "suspected_device"
    UNAUTHORISED_ACCESS = "unauthorised_access"
    UNLAWFUL_INTERFERENCE = "unlawful_interference"
    BEHAVIOUR = "behaviour"
    DETENTION = "detention"
    THREAT = "threat"
    DAMAGE = "damage"
    PATROL = "patrol"
    OTHER = "other"


class GuardPointResult(str, Enum):
    OK = "ok"
    PROBLEM = "problem"


def _organisation() -> Mapped[str]:
    return mapped_column(
        sa.String(100),
        sa.ForeignKey("org.organisation.id", ondelete="CASCADE"),
        index=True,
    )


class Workplace(Base):
    """An airport that a person with a Security role works at. No row: they see none."""

    __tablename__ = "workplace"
    __table_args__ = (
        sa.UniqueConstraint(
            "organisation_id", "user_id", "airport", name="workplace_once"
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(
        sa.String(100), sa.ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    user_id: Mapped[uuid.UUID]
    airport: Mapped[str] = mapped_column(sa.String(4))
    chosen_by: Mapped[uuid.UUID]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class Post(Base):
    """A place that a guard stands at."""

    __tablename__ = "post"
    __table_args__ = (
        sa.UniqueConstraint("organisation_id", "airport", "name", name="post_name"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = _organisation()
    airport: Mapped[str] = mapped_column(sa.String(4))
    name: Mapped[str] = mapped_column(sa.String(80))
    archived_at: Mapped[datetime | None]
    revision: Mapped[int] = mapped_column(default=1)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class Patrol(Base):
    """A round that guards walk: a name and its points in order."""

    __tablename__ = "patrol"
    __table_args__ = (
        sa.UniqueConstraint("organisation_id", "airport", "name", name="patrol_name"),
        sa.CheckConstraint(
            "per_shift IS NULL OR per_shift BETWEEN 1 AND 50", name="per_shift"
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = _organisation()
    airport: Mapped[str] = mapped_column(sa.String(4))
    name: Mapped[str] = mapped_column(sa.String(80))
    #: The names of the points, in walking order. A round copies them when it starts.
    points: Mapped[list[str]] = mapped_column(JSONB)
    #: How many rounds a shift should walk; NULL when nobody has said.
    per_shift: Mapped[int | None]
    archived_at: Mapped[datetime | None]
    revision: Mapped[int] = mapped_column(default=1)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class Shift(Base):
    """One shift of one airport. It is written three times: started, handed over and
    accepted. ``summary`` is how things stood at the handover and never changes."""

    __tablename__ = "shift"
    __table_args__ = (
        sa.Index(
            "shift_one_running",
            "organisation_id",
            "airport",
            unique=True,
            postgresql_where=sa.text("handed_over_at IS NULL"),
        ),
        sa.Index("shift_started_idx", "organisation_id", "airport", "started_at"),
        sa.CheckConstraint(
            "(handed_over_at IS NULL) = (summary IS NULL)", name="handover"
        ),
        sa.CheckConstraint(
            "accepted_at IS NULL OR handed_over_at IS NOT NULL", name="acceptance"
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(
        sa.String(100), sa.ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    airport: Mapped[str] = mapped_column(sa.String(4))
    started_by: Mapped[uuid.UUID]
    started_at: Mapped[datetime] = mapped_column(default=utc_now)
    handed_over_by: Mapped[uuid.UUID | None]
    handed_over_at: Mapped[datetime | None]
    note: Mapped[str | None] = mapped_column(sa.Text)
    #: ``schemas.StoredSummary``: account ids and counts, no names of people.
    summary: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    accepted_by: Mapped[uuid.UUID | None]
    accepted_at: Mapped[datetime | None]
    #: Why the person who handed over also accepted: nobody else was on duty.
    accepted_alone: Mapped[str | None] = mapped_column(sa.String(500))


class Duty(Base):
    """One person at one post, from one time to another."""

    __tablename__ = "duty"
    __table_args__ = (
        sa.Index(
            "duty_one_post_each",
            "organisation_id",
            "officer_id",
            unique=True,
            postgresql_where=sa.text("ended_at IS NULL"),
        ),
        sa.Index("duty_post_idx", "post_id", "started_at"),
        sa.CheckConstraint("ended_at IS NULL OR ended_at >= started_at", name="order"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = _organisation()
    post_id: Mapped[uuid.UUID] = mapped_column(
        sa.ForeignKey(f"{SCHEMA}.post.id", ondelete="CASCADE")
    )
    officer_id: Mapped[uuid.UUID]
    placed_by: Mapped[uuid.UUID]
    started_at: Mapped[datetime] = mapped_column(default=utc_now)
    ended_at: Mapped[datetime | None]
    ended_by: Mapped[uuid.UUID | None]
    #: What the next person at this post has to know.
    note: Mapped[str | None] = mapped_column(sa.String(1000))


class Round(Base):
    """One walk of a patrol by one person."""

    __tablename__ = "round"
    __table_args__ = (
        sa.Index(
            "round_one_each",
            "organisation_id",
            "officer_id",
            unique=True,
            postgresql_where=sa.text("finished_at IS NULL"),
        ),
        sa.Index("round_patrol_idx", "patrol_id", "started_at"),
        sa.Index("round_started_idx", "organisation_id", "airport", "started_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(
        sa.String(100), sa.ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    airport: Mapped[str] = mapped_column(sa.String(4))
    patrol_id: Mapped[uuid.UUID] = mapped_column(
        sa.ForeignKey(f"{SCHEMA}.patrol.id", ondelete="CASCADE")
    )
    patrol_name: Mapped[str] = mapped_column(sa.String(80))
    officer_id: Mapped[uuid.UUID]
    started_at: Mapped[datetime] = mapped_column(default=utc_now)
    finished_at: Mapped[datetime | None]
    #: The walker, or a supervisor; NULL when the account was closed.
    finished_by: Mapped[uuid.UUID | None]
    #: Why the round ended with points not checked; NULL for a complete round.
    stopped_reason: Mapped[str | None] = mapped_column(sa.String(500))

    @classmethod
    def has_unchecked_points(cls) -> sa.Exists:
        return (
            sa.select(RoundPoint.id)
            .where(RoundPoint.round_id == cls.id, RoundPoint.result.is_(None))
            .correlate(cls)
            .exists()
        )


class RoundPoint(Base):
    __tablename__ = "round_point"
    __table_args__ = (
        sa.UniqueConstraint("round_id", "position", name="round_point_position"),
        sa.CheckConstraint(
            "result IS NULL OR result IN ('ok', 'problem')", name="result"
        ),
        sa.CheckConstraint("(result IS NULL) = (checked_at IS NULL)", name="checked"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = _organisation()
    round_id: Mapped[uuid.UUID] = mapped_column(
        sa.ForeignKey(f"{SCHEMA}.round.id", ondelete="CASCADE")
    )
    position: Mapped[int]
    name: Mapped[str] = mapped_column(sa.String(80))
    result: Mapped[str | None] = mapped_column(sa.String(10))
    checked_at: Mapped[datetime | None]


class ReportCounter(Base):
    """The last reference number given in a year."""

    __tablename__ = "report_counter"
    __table_args__ = {"schema": SCHEMA}

    organisation_id: Mapped[str] = mapped_column(
        sa.String(100),
        sa.ForeignKey("org.organisation.id", ondelete="CASCADE"),
        primary_key=True,
    )
    year: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    last_number: Mapped[int]


class Report(Base):
    """A security report. What was written first is never changed: later facts are
    notes, and closing adds how it ended."""

    __tablename__ = "report"
    __table_args__ = (
        sa.UniqueConstraint("organisation_id", "reference", name="report_reference"),
        sa.UniqueConstraint("round_point_id", name="report_round_point"),
        sa.Index("report_happened_idx", "organisation_id", "happened_at"),
        sa.Index("report_by_idx", "organisation_id", "reported_by"),
        sa.CheckConstraint(
            f"kind IN ({', '.join(repr(k.value) for k in GuardReportKind)})",
            name="kind",
        ),
        sa.CheckConstraint("(closed_at IS NULL) = (outcome IS NULL)", name="closing"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(
        sa.String(100), sa.ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    airport: Mapped[str] = mapped_column(sa.String(4))
    reference: Mapped[str] = mapped_column(sa.String(20))
    kind: Mapped[str] = mapped_column(sa.String(30))
    happened_at: Mapped[datetime]
    place: Mapped[str] = mapped_column(sa.String(120))
    text: Mapped[str] = mapped_column(sa.Text)
    action_taken: Mapped[str | None] = mapped_column(sa.Text)
    #: The point of a round where a guard found the problem.
    round_point_id: Mapped[uuid.UUID | None] = mapped_column(
        sa.ForeignKey(f"{SCHEMA}.round_point.id", ondelete="SET NULL")
    )
    reported_by: Mapped[uuid.UUID]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    #: An ``incidents.incident`` record: a stored id, never a foreign key.
    incident_id: Mapped[str | None] = mapped_column(sa.String(100))
    closed_by: Mapped[uuid.UUID | None]
    closed_at: Mapped[datetime | None]
    outcome: Mapped[str | None] = mapped_column(sa.Text)
    #: Why the person who wrote it also closed it: nobody else was on duty.
    closed_alone: Mapped[str | None] = mapped_column(sa.String(500))


class ReportNote(Base):
    """A later fact about a report. Rows are only ever inserted."""

    __tablename__ = "report_note"
    __table_args__ = (
        sa.Index("report_note_idx", "report_id", "created_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = _organisation()
    report_id: Mapped[uuid.UUID] = mapped_column(
        sa.ForeignKey(f"{SCHEMA}.report.id", ondelete="CASCADE")
    )
    author_id: Mapped[uuid.UUID]
    text: Mapped[str] = mapped_column(sa.Text)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
