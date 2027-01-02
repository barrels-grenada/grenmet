"""Organisation-owned maintenance records in the main database (ADR-0067)."""

import secrets
import uuid
from datetime import date, datetime
from enum import Enum

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now

SCHEMA = "workorders"


class WorkOrderStatus(str, Enum):
    OPEN = "open"
    ASSIGNED = "assigned"
    IN_PROGRESS = "in_progress"
    WAITING = "waiting"
    DONE = "done"
    CLOSED = "closed"
    CANCELLED = "cancelled"


class WorkOrderPriority(str, Enum):
    URGENT = "urgent"
    HIGH = "high"
    NORMAL = "normal"
    LOW = "low"


class WorkOrderStep(str, Enum):
    """What happened to an order, in its history."""

    OPENED = "opened"
    ASSIGNED = "assigned"
    REASSIGNED = "reassigned"
    STARTED = "started"
    PAUSED = "paused"
    RESUMED = "resumed"
    COMPLETED = "completed"
    SENT_BACK = "sent_back"
    CLOSED = "closed"
    REOPENED = "reopened"
    CANCELLED = "cancelled"
    EDITED = "edited"
    FINDING_SOLVED = "finding_solved"
    FINDING_CHANGED = "finding_changed"
    FINDING_ACCEPTED = "finding_accepted"


class WorkOrderRow:
    id: Mapped[str] = mapped_column(
        sa.String(100), primary_key=True, default=lambda: f"wo_{secrets.token_hex(12)}"
    )
    organisation_id: Mapped[str] = mapped_column(
        sa.String(100), sa.ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class WorkOrderCounter(Base):
    __tablename__ = "counter"
    __table_args__ = {"schema": SCHEMA}
    organisation_id: Mapped[str] = mapped_column(
        sa.String(100),
        sa.ForeignKey("org.organisation.id", ondelete="CASCADE"),
        primary_key=True,
    )
    year: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    last_number: Mapped[int]


class WorkOrderAsset(WorkOrderRow, Base):
    __tablename__ = "asset"
    __table_args__ = (
        sa.UniqueConstraint("organisation_id", "code"),
        {"schema": SCHEMA},
    )
    name: Mapped[str] = mapped_column(sa.String(200))
    code: Mapped[str] = mapped_column(sa.String(24))
    kind: Mapped[str] = mapped_column(sa.String(100))
    place: Mapped[str] = mapped_column(sa.String(200))
    version: Mapped[int] = mapped_column(server_default="1")
    in_service: Mapped[bool] = mapped_column(default=True)
    note: Mapped[str | None] = mapped_column(sa.Text)


class WorkOrderTemplate(WorkOrderRow, Base):
    __tablename__ = "template"
    __table_args__ = (
        sa.Index("wo_template_org_idx", "organisation_id"),
        {"schema": SCHEMA},
    )
    title: Mapped[str] = mapped_column(sa.String(200))
    description: Mapped[str] = mapped_column(sa.Text)
    priority: Mapped[str] = mapped_column(sa.String(10))
    category: Mapped[str] = mapped_column(sa.String(100))
    checks: Mapped[list[dict[str, str | bool]]] = mapped_column(JSONB)


class WorkOrderSchedule(WorkOrderRow, Base):
    __tablename__ = "schedule"
    __table_args__ = (
        sa.CheckConstraint(
            "every > 0 AND unit IN ('days','weeks','months')", name="period"
        ),
        sa.Index("wo_schedule_due_idx", "next_due", "organisation_id"),
        sa.Index("wo_schedule_org_due_idx", "organisation_id", "next_due", "id"),
        sa.Index(
            "wo_schedule_state_due_idx",
            "organisation_id",
            "active",
            "next_due",
            "id",
            postgresql_where=sa.text("ended IS FALSE"),
        ),
        sa.Index("wo_schedule_org_idx", "organisation_id"),
        sa.Index("wo_schedule_asset_idx", "asset_id"),
        sa.Index("wo_schedule_template_idx", "template_id"),
        {"schema": SCHEMA},
    )
    template_id: Mapped[str] = mapped_column(sa.ForeignKey("workorders.template.id"))
    asset_id: Mapped[str | None] = mapped_column(sa.ForeignKey("workorders.asset.id"))
    place: Mapped[str] = mapped_column(sa.String(200))
    every: Mapped[int]
    unit: Mapped[str] = mapped_column(sa.String(10))
    first_due: Mapped[date]
    next_due: Mapped[date]
    version: Mapped[int] = mapped_column(server_default="1")
    ended: Mapped[bool] = mapped_column(server_default=sa.false())
    active: Mapped[bool] = mapped_column(default=True)


class WorkOrder(WorkOrderRow, Base):
    __tablename__ = "work_order"
    __table_args__ = (
        sa.UniqueConstraint("organisation_id", "number", name="wo_number_key"),
        sa.Index("wo_source_idx", "organisation_id", "source_kind", "source_id"),
        sa.Index(
            "wo_unfinished_source_key",
            "organisation_id",
            "source_kind",
            "source_id",
            unique=True,
            postgresql_where=sa.text("status NOT IN ('closed','cancelled')"),
        ),
        sa.CheckConstraint(
            "(source_kind IS NULL) = (source_id IS NULL)", name="source_pair"
        ),
        sa.CheckConstraint("assigned_to IS NULL OR team IS NULL", name="one_assignee"),
        sa.UniqueConstraint("schedule_id", "scheduled_for", name="wo_occurrence_key"),
        sa.CheckConstraint(
            "status IN ('open','assigned','in_progress','waiting','done','closed','cancelled')",
            name="status",
        ),
        sa.CheckConstraint(
            "priority IN ('urgent','high','normal','low')", name="priority"
        ),
        sa.Index("wo_board_idx", "organisation_id", "status", "due_at"),
        sa.Index("wo_asset_idx", "asset_id"),
        sa.Index("wo_template_idx", "template_id"),
        {"schema": SCHEMA},
    )
    number: Mapped[str] = mapped_column(sa.String(30))
    title: Mapped[str] = mapped_column(sa.String(200))
    description: Mapped[str] = mapped_column(sa.Text)
    place: Mapped[str] = mapped_column(sa.String(200))
    place_kind: Mapped[str | None] = mapped_column(sa.String(60))
    place_id: Mapped[str | None] = mapped_column(sa.String(100))
    latitude: Mapped[float | None]
    longitude: Mapped[float | None]
    priority: Mapped[str] = mapped_column(sa.String(10))
    category: Mapped[str] = mapped_column(sa.String(100))
    asset_id: Mapped[str | None] = mapped_column(sa.ForeignKey("workorders.asset.id"))
    template_id: Mapped[str | None] = mapped_column(
        sa.ForeignKey("workorders.template.id")
    )
    requested_by: Mapped[uuid.UUID | None]
    assigned_to: Mapped[uuid.UUID | None]
    team: Mapped[str | None] = mapped_column(sa.String(100))
    due_at: Mapped[datetime | None]
    status: Mapped[str] = mapped_column(
        sa.String(20), default=WorkOrderStatus.OPEN.value
    )
    version: Mapped[int] = mapped_column(default=1)
    #: The last version its source was told; an edit raises only ``version``.
    announced_version: Mapped[int | None]
    waiting_reason: Mapped[str | None] = mapped_column(sa.String(500))
    waiting_until: Mapped[date | None]
    waiting_since: Mapped[datetime | None]
    started_at: Mapped[datetime | None]
    completed_by: Mapped[uuid.UUID | None]
    completed_at: Mapped[datetime | None]
    closed_by: Mapped[uuid.UUID | None]
    closed_at: Mapped[datetime | None]
    cancel_reason: Mapped[str | None] = mapped_column(sa.String(500))
    source_kind: Mapped[str | None] = mapped_column(sa.String(60))
    source_id: Mapped[str | None] = mapped_column(sa.String(100))
    #: The newest request this order answers; every message about it carries this.
    request_id: Mapped[str | None] = mapped_column(sa.String(100))
    #: What the source said last. Its next news changes the order only where this
    #: differs, so what a person set on the order stays.
    source_change: Mapped[int | None]
    source_priority: Mapped[str | None] = mapped_column(sa.String(10))
    source_solve_before: Mapped[date | None]
    schedule_id: Mapped[str | None] = mapped_column(
        sa.ForeignKey("workorders.schedule.id")
    )
    scheduled_for: Mapped[date | None]


class WorkOrderRequest(WorkOrderRow, Base):
    """A request another module made, kept so that a repeat of it does nothing.

    ``order_id`` is empty when it was refused, or arrived after a newer one."""

    __tablename__ = "source_request"
    __table_args__ = (
        sa.UniqueConstraint(
            "organisation_id",
            "source_kind",
            "source_id",
            "request_id",
            name="wo_request_key",
        ),
        sa.Index("wo_request_order_idx", "order_id"),
        {"schema": SCHEMA},
    )
    source_kind: Mapped[str] = mapped_column(sa.String(60))
    source_id: Mapped[str] = mapped_column(sa.String(100))
    request_id: Mapped[str] = mapped_column(sa.String(100))
    #: Rises with every request for the source; empty when the sender does not count.
    request_number: Mapped[int | None]
    order_id: Mapped[str | None] = mapped_column(
        sa.ForeignKey("workorders.work_order.id")
    )


class WorkOrderCheck(WorkOrderRow, Base):
    __tablename__ = "order_check"
    __table_args__ = (
        sa.UniqueConstraint("order_id", "position"),
        sa.Index("wo_check_org_idx", "organisation_id"),
        {"schema": SCHEMA},
    )
    order_id: Mapped[str] = mapped_column(sa.ForeignKey("workorders.work_order.id"))
    position: Mapped[int]
    label: Mapped[str] = mapped_column(sa.String(200))
    required: Mapped[bool]
    done_by: Mapped[uuid.UUID | None]
    done_at: Mapped[datetime | None]
    done_recorded_at: Mapped[datetime | None]
    #: When it was last set or cleared, by the clock of whoever did it. An older change
    #: that arrives later is left out.
    changed_at: Mapped[datetime | None]


class WorkOrderLine(WorkOrderRow, Base):
    """Append-only comment, labour, part or private photo.

    A manager can hide one: its content is no longer shown and its photo is
    detached. ``returned`` marks the reason done work was sent back.

    A photo of the fault that came with the request has ``source_file_id`` and no
    author. The worker copies it into ``file_id``; ``photo_missing`` says it could not.
    """

    __tablename__ = "line"
    __table_args__ = (
        sa.UniqueConstraint("order_id", "file_id"),
        sa.Index("wo_line_org_idx", "organisation_id"),
        sa.Index("wo_line_file_idx", "file_id"),
        sa.Index("wo_line_source_file_idx", "source_file_id"),
        sa.Index("wo_line_hidden_file_idx", "hidden_file_id"),
        {"schema": SCHEMA},
    )
    order_id: Mapped[str] = mapped_column(sa.ForeignKey("workorders.work_order.id"))
    author_id: Mapped[uuid.UUID | None]
    text: Mapped[str | None] = mapped_column(sa.Text)
    minutes: Mapped[int | None]
    part: Mapped[str | None] = mapped_column(sa.String(200))
    quantity: Mapped[int | None]
    file_id: Mapped[uuid.UUID | None]
    source_file_id: Mapped[uuid.UUID | None]
    photo_missing: Mapped[bool] = mapped_column(default=False)
    returned: Mapped[bool] = mapped_column(default=False)
    hidden_by: Mapped[uuid.UUID | None]
    hidden_at: Mapped[datetime | None]
    hidden_reason: Mapped[str | None] = mapped_column(sa.String(500))
    #: The photo the line had (``holds``).
    hidden_file_id: Mapped[uuid.UUID | None]


class WorkOrderEvent(WorkOrderRow, Base):
    """One step of an order: who, what, when and why. Append-only.

    ``at`` is the time that counts, ``created_at`` when the server wrote it down and
    ``occurred_at`` what the phone said. The reason for sending work back stays in its
    line, so that hiding the line hides it here too."""

    __tablename__ = "order_event"
    __table_args__ = (
        sa.Index("wo_event_order_idx", "order_id", "created_at"),
        sa.Index("wo_event_org_idx", "organisation_id"),
        sa.Index("wo_event_line_idx", "line_id"),
        {"schema": SCHEMA},
    )
    order_id: Mapped[str] = mapped_column(sa.ForeignKey("workorders.work_order.id"))
    what: Mapped[str] = mapped_column(sa.String(20))
    by: Mapped[uuid.UUID | None]
    at: Mapped[datetime]
    occurred_at: Mapped[datetime | None]
    reason: Mapped[str | None] = mapped_column(sa.String(500))
    line_id: Mapped[str | None] = mapped_column(sa.ForeignKey("workorders.line.id"))
