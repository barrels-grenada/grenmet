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
    active: Mapped[bool] = mapped_column(default=True)


class WorkOrder(WorkOrderRow, Base):
    __tablename__ = "work_order"
    __table_args__ = (
        sa.UniqueConstraint("organisation_id", "number", name="wo_number_key"),
        sa.UniqueConstraint(
            "organisation_id", "source_kind", "source_id", name="wo_source_key"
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
    source_kind: Mapped[str | None] = mapped_column(sa.String(60))
    source_id: Mapped[str | None] = mapped_column(sa.String(100))
    schedule_id: Mapped[str | None] = mapped_column(
        sa.ForeignKey("workorders.schedule.id")
    )
    scheduled_for: Mapped[date | None]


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


class WorkOrderLine(WorkOrderRow, Base):
    """Append-only comment, labour, part or private photo."""

    __tablename__ = "line"
    __table_args__ = (
        sa.UniqueConstraint("order_id", "file_id"),
        sa.Index("wo_line_org_idx", "organisation_id"),
        sa.Index("wo_line_file_idx", "file_id"),
        {"schema": SCHEMA},
    )
    order_id: Mapped[str] = mapped_column(sa.ForeignKey("workorders.work_order.id"))
    author_id: Mapped[uuid.UUID]
    text: Mapped[str | None] = mapped_column(sa.Text)
    minutes: Mapped[int | None]
    part: Mapped[str | None] = mapped_column(sa.String(200))
    quantity: Mapped[int | None]
    file_id: Mapped[uuid.UUID | None]
