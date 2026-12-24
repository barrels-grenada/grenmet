"""Operations log tables (ADR-0067, main database, ``opslog`` schema).

``log`` is one named logbook of an organisation (operations, security, duty
managers). ``category`` is a three-level tree per log. ``entry`` is one
time-stamped line written by a person or posted by another module through the
outbox (``source = 'automatic'``). ``entry_comment`` rows are only ever
inserted: an update to an entry never rewrites what it said. Author ids are
auth user ids with no foreign key, so deleting an account never deletes a log.
Datetimes are naive UTC.
"""

import secrets
import uuid
from datetime import date, datetime
from enum import Enum
from typing import Any

import sqlalchemy as sa
from sqlalchemy import ForeignKey, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now

SCHEMA = "opslog"
MAX_CATEGORY_DEPTH = 3
MAX_EDIT_WINDOW_MINUTES = 10080  # one week


class OpsLogEditRule(str, Enum):
    """What may change after an entry is written."""

    OPEN = "open"  # the author may edit, within the edit window if one is set
    APPEND_ONLY = "append_only"  # no edits; comments add updates
    LOCKED = "locked"  # no edits and no comments


class OpsLogEntrySource(str, Enum):
    MANUAL = "manual"
    AUTOMATIC = "automatic"


def _values(enum: type[Enum]) -> str:
    return ", ".join(f"'{member.value}'" for member in enum)


def new_log_id() -> str:
    return f"olg_{secrets.token_hex(8)}"


def new_category_id() -> str:
    return f"olc_{secrets.token_hex(8)}"


def new_entry_id() -> str:
    return f"ole_{secrets.token_hex(8)}"


def new_comment_id() -> str:
    return f"olm_{secrets.token_hex(8)}"


class OpsLog(Base):
    __tablename__ = "log"
    __table_args__ = (
        sa.UniqueConstraint("organisation_id", "name", name="log_organisation_name"),
        sa.CheckConstraint(
            f"edit_rule IN ({_values(OpsLogEditRule)})", name="edit_rule"
        ),
        sa.CheckConstraint(
            "edit_window_minutes IS NULL OR edit_window_minutes BETWEEN 1 AND "
            f"{MAX_EDIT_WINDOW_MINUTES}",
            name="edit_window",
        ),
        sa.CheckConstraint("char_length(name) BETWEEN 1 AND 80", name="name"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(String(100), primary_key=True, default=new_log_id)
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(80))
    description: Mapped[str | None] = mapped_column(String(500))
    edit_rule: Mapped[str] = mapped_column(
        String(20), default=OpsLogEditRule.OPEN.value
    )
    #: Minutes after writing during which the author may still edit (``open`` only).
    #: NULL means no limit.
    edit_window_minutes: Mapped[int | None]
    #: Whether this log receives automatic entries from other modules when a
    #: message names no log.
    automatic_entries: Mapped[bool] = mapped_column(default=True)
    #: The airport the log is about (ICAO location indicator). NULL for an
    #: organisation with one airport, or a log about no airport in particular.
    airport: Mapped[str | None] = mapped_column(String(4))
    archived_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


class OpsLogCategory(Base):
    __tablename__ = "category"
    __table_args__ = (
        sa.CheckConstraint(f"depth BETWEEN 1 AND {MAX_CATEGORY_DEPTH}", name="depth"),
        sa.CheckConstraint("char_length(name) BETWEEN 1 AND 80", name="name"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=new_category_id
    )
    log_id: Mapped[str] = mapped_column(
        String(100), ForeignKey(f"{SCHEMA}.log.id", ondelete="CASCADE"), index=True
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE"), index=True
    )
    parent_id: Mapped[str | None] = mapped_column(
        String(100), ForeignKey(f"{SCHEMA}.category.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(80))
    depth: Mapped[int] = mapped_column(sa.SmallInteger)
    archived_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class OpsLogEntry(Base):
    __tablename__ = "entry"
    __table_args__ = (
        sa.CheckConstraint(f"source IN ({_values(OpsLogEntrySource)})", name="source"),
        sa.CheckConstraint("char_length(text) BETWEEN 1 AND 5000", name="text"),
        sa.CheckConstraint(
            "(source_kind IS NULL) = (source_id IS NULL)", name="source_ref"
        ),
        sa.UniqueConstraint("outbox_message_id", name="entry_outbox_message_id_key"),
        # The log listing: newest first, keyset on (occurred_at, id).
        sa.Index("entry_log_occurred_idx", "log_id", "occurred_at", "id"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(String(100), primary_key=True, default=new_entry_id)
    log_id: Mapped[str] = mapped_column(
        String(100), ForeignKey(f"{SCHEMA}.log.id", ondelete="CASCADE")
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE"), index=True
    )
    category_id: Mapped[str | None] = mapped_column(
        String(100),
        ForeignKey(f"{SCHEMA}.category.id", ondelete="SET NULL"),
        index=True,
    )
    occurred_at: Mapped[datetime]
    #: NULL for an automatic entry.
    author_id: Mapped[uuid.UUID | None] = mapped_column(index=True)
    text: Mapped[str] = mapped_column(Text)
    location: Mapped[str | None] = mapped_column(String(200))
    private: Mapped[bool] = mapped_column(default=False)
    source: Mapped[str] = mapped_column(
        String(20), default=OpsLogEntrySource.MANUAL.value
    )
    #: The record another module posted this entry about, as ``(kind, id)``
    #: (ADR-0067), for example ``("incidents.incident", "inc_...")``.
    source_kind: Mapped[str | None] = mapped_column(String(60))
    source_id: Mapped[str | None] = mapped_column(String(100))
    #: The outbox message that posted it, so a repeated delivery adds nothing.
    outbox_message_id: Mapped[uuid.UUID | None]
    edited_at: Mapped[datetime | None]
    #: Set when someone marks the entry as an open item for the next shift.
    follow_up_at: Mapped[datetime | None]
    follow_up_by: Mapped[uuid.UUID | None]
    #: Set when the open item is closed; NULL while it is still open.
    follow_up_closed_at: Mapped[datetime | None]
    follow_up_closed_by: Mapped[uuid.UUID | None]
    #: An open item is an action (``actions.py``): who does it and by which
    #: Grenada day, when someone started, and why it was dropped if it was.
    follow_up_owner_id: Mapped[uuid.UUID | None]
    #: A department or company that does it, never a person.
    follow_up_team: Mapped[str | None] = mapped_column(String(80))
    follow_up_due_on: Mapped[date | None]
    follow_up_started_at: Mapped[datetime | None]
    follow_up_dropped_reason: Mapped[str | None] = mapped_column(String(500))
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


class OpsLogComment(Base):
    """An update to an entry. Rows are only ever inserted."""

    __tablename__ = "entry_comment"
    __table_args__ = (
        sa.CheckConstraint("char_length(text) BETWEEN 1 AND 2000", name="text"),
        sa.Index("entry_comment_entry_created_idx", "entry_id", "created_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=new_comment_id
    )
    entry_id: Mapped[str] = mapped_column(
        String(100), ForeignKey(f"{SCHEMA}.entry.id", ondelete="CASCADE")
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE"), index=True
    )
    author_id: Mapped[uuid.UUID]
    text: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


def new_handover_id() -> str:
    return f"olh_{secrets.token_hex(8)}"


class OpsLogHandover(Base):
    """A shift handover of one log: a copy of the open and closed items as they
    stood when it was made. Afterwards it is only acknowledged or withdrawn,
    once. People are stored as ids, so their names leave with their accounts."""

    __tablename__ = "handover"
    __table_args__ = (
        sa.CheckConstraint("period_to > period_from", name="period"),
        sa.CheckConstraint(
            "note IS NULL OR char_length(note) BETWEEN 1 AND 2000", name="note"
        ),
        sa.CheckConstraint(
            "(acknowledged_at IS NULL) = (acknowledged_by IS NULL)",
            name="acknowledgement",
        ),
        sa.CheckConstraint(
            "acknowledged_at IS NULL OR withdrawn_at IS NULL", name="withdrawal"
        ),
        sa.Index("handover_log_created_idx", "log_id", "created_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=new_handover_id
    )
    log_id: Mapped[str] = mapped_column(
        String(100), ForeignKey(f"{SCHEMA}.log.id", ondelete="CASCADE")
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE"), index=True
    )
    log_name: Mapped[str] = mapped_column(String(80))
    period_from: Mapped[datetime]
    period_to: Mapped[datetime]
    #: Where the shift before this one ended, as known when this was made.
    previous_period_to: Mapped[datetime | None]
    note: Mapped[str | None] = mapped_column(Text)
    #: ``handover.StoredItem`` rows, private ones included; readers without
    #: ``opslog.entries.private`` are given the others only.
    items: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)
    #: ``handover.Counts``: how many items there were, so a list needs no items.
    counts: Mapped[dict[str, Any]] = mapped_column(JSONB)
    created_by: Mapped[uuid.UUID]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    acknowledged_by: Mapped[uuid.UUID | None]
    acknowledged_at: Mapped[datetime | None]
    #: Whether the person who acknowledged could see private items.
    acknowledger_saw_private: Mapped[bool | None]
    withdrawn_by: Mapped[uuid.UUID | None]
    withdrawn_at: Mapped[datetime | None]


def new_attachment_id() -> str:
    return f"ola_{secrets.token_hex(8)}"


class OpsLogAttachment(Base):
    """A photo added to an entry: the storage upload id only (purpose
    ``opslog-photo``). Rows are only ever inserted."""

    __tablename__ = "entry_attachment"
    __table_args__ = (
        sa.UniqueConstraint("entry_id", "file_id", name="entry_attachment_entry_file"),
        sa.CheckConstraint(
            "caption IS NULL OR char_length(caption) BETWEEN 1 AND 200",
            name="caption",
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=new_attachment_id
    )
    entry_id: Mapped[str] = mapped_column(
        String(100),
        ForeignKey(f"{SCHEMA}.entry.id", ondelete="CASCADE"),
        index=True,
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE"), index=True
    )
    file_id: Mapped[uuid.UUID] = mapped_column(index=True)
    caption: Mapped[str | None] = mapped_column(String(200))
    added_by: Mapped[uuid.UUID]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class OpsLogSummarySubscriber(Base):
    """A member who asked for a log's daily summary (bell and email)."""

    __tablename__ = "summary_subscriber"
    __table_args__ = ({"schema": SCHEMA},)

    log_id: Mapped[str] = mapped_column(
        String(100),
        ForeignKey(f"{SCHEMA}.log.id", ondelete="CASCADE"),
        primary_key=True,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class OpsLogFollowUpPeriod(Base):
    """An earlier opening of an action that was closed and then opened again. The
    entry holds the latest opening only; the daily report needs to know how an
    action stood on a day gone by. Rows are only ever inserted, and name nobody."""

    __tablename__ = "follow_up_period"
    __table_args__ = (
        sa.CheckConstraint("closed_at >= opened_at", name="order"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=lambda: f"olf_{secrets.token_hex(8)}"
    )
    entry_id: Mapped[str] = mapped_column(
        String(100), ForeignKey(f"{SCHEMA}.entry.id", ondelete="CASCADE"), index=True
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE"), index=True
    )
    opened_at: Mapped[datetime]
    started_at: Mapped[datetime | None]
    closed_at: Mapped[datetime]
    dropped_reason: Mapped[str | None] = mapped_column(String(500))


class OpsLogDailyReport(Base):
    """The daily report of one airport and one Grenada day: what the duty manager
    adds by hand. What the system gathers is read live until it is sent, and then
    kept in a version. It has no stored status: it is sent once it has a version."""

    __tablename__ = "daily_report"
    __table_args__ = (
        sa.UniqueConstraint(
            "organisation_id",
            "airport",
            "day",
            name="daily_report_organisation_airport_day",
            postgresql_nulls_not_distinct=True,
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=lambda: f"olr_{secrets.token_hex(8)}"
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    airport: Mapped[str | None] = mapped_column(String(4))
    day: Mapped[date]
    staffing: Mapped[str | None] = mapped_column(Text)
    equipment: Mapped[str | None] = mapped_column(Text)
    works: Mapped[str | None] = mapped_column(Text)
    remark: Mapped[str | None] = mapped_column(Text)
    #: Counts the edits, so two duty managers cannot overwrite each other unseen.
    revision: Mapped[int] = mapped_column(default=1)
    created_by: Mapped[uuid.UUID]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_by: Mapped[uuid.UUID | None]
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


class OpsLogDailyReportVersion(Base):
    """A report as it was sent. Rows are only ever inserted; a later change is a
    new version with a reason."""

    __tablename__ = "daily_report_version"
    __table_args__ = (
        sa.UniqueConstraint("report_id", "number", name="daily_report_version_number"),
        sa.CheckConstraint("number = 1 OR reason IS NOT NULL", name="reason"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=lambda: f"olv_{secrets.token_hex(8)}"
    )
    report_id: Mapped[str] = mapped_column(
        String(100), ForeignKey(f"{SCHEMA}.daily_report.id", ondelete="CASCADE")
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE"), index=True
    )
    number: Mapped[int]
    reason: Mapped[str | None] = mapped_column(String(500))
    #: ``daily_report.StoredContent``.
    content: Mapped[dict[str, Any]] = mapped_column(JSONB)
    submitted_by: Mapped[uuid.UUID]
    submitted_at: Mapped[datetime] = mapped_column(default=utc_now)


class ProjectState(str, Enum):
    ON_TRACK = "on_track"
    AT_RISK = "at_risk"
    DELAYED = "delayed"
    FINISHED = "finished"


class OpsLogProject(Base):
    """A project whose weekly progress stands in the daily report."""

    __tablename__ = "project"
    __table_args__ = (
        sa.CheckConstraint("char_length(name) BETWEEN 1 AND 120", name="name"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=lambda: f"olp_{secrets.token_hex(8)}"
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE"), index=True
    )
    airport: Mapped[str | None] = mapped_column(String(4))
    name: Mapped[str] = mapped_column(String(120))
    archived_at: Mapped[datetime | None]
    created_by: Mapped[uuid.UUID]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


class OpsLogProjectArchivedPeriod(Base):
    """A time a project was archived before it was put back in the list. The project
    holds the latest archiving only; the report of a day gone by needs the earlier
    ones. Rows are only ever inserted, and name nobody."""

    __tablename__ = "project_archived_period"
    __table_args__ = (
        sa.CheckConstraint("restored_at >= archived_at", name="order"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=lambda: f"ola_{secrets.token_hex(8)}"
    )
    project_id: Mapped[str] = mapped_column(
        String(100), ForeignKey(f"{SCHEMA}.project.id", ondelete="CASCADE"), index=True
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE"), index=True
    )
    archived_at: Mapped[datetime]
    restored_at: Mapped[datetime]


class OpsLogProjectNote(Base):
    """How a project stood in one week. Rows are only ever inserted; the newest
    note of a week counts."""

    __tablename__ = "project_note"
    __table_args__ = (
        sa.CheckConstraint(f"state IN ({_values(ProjectState)})", name="state"),
        sa.CheckConstraint("percent BETWEEN 0 AND 100", name="percent"),
        sa.Index("project_note_project_week_idx", "project_id", "week_of"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=lambda: f"oln_{secrets.token_hex(8)}"
    )
    project_id: Mapped[str] = mapped_column(
        String(100), ForeignKey(f"{SCHEMA}.project.id", ondelete="CASCADE")
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE"), index=True
    )
    #: The Monday of the week.
    week_of: Mapped[date]
    state: Mapped[str] = mapped_column(String(10))
    percent: Mapped[int] = mapped_column(sa.SmallInteger)
    next_step: Mapped[str] = mapped_column(String(500))
    risk: Mapped[str | None] = mapped_column(String(500))
    author_id: Mapped[uuid.UUID]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class OpsLogCategoryFollower(Base):
    """A member who wants to hear about new entries under a category."""

    __tablename__ = "category_follower"
    __table_args__ = ({"schema": SCHEMA},)

    category_id: Mapped[str] = mapped_column(
        String(100),
        ForeignKey(f"{SCHEMA}.category.id", ondelete="CASCADE"),
        primary_key=True,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
