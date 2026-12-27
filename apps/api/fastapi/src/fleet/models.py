"""Fleet records in the main database. Timestamps are naive UTC."""

from datetime import date, datetime
from uuid import UUID, uuid4

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base

from . import check_lists


class Vehicle(Base):
    __tablename__ = "vehicle"
    __table_args__ = (
        sa.UniqueConstraint("organisation_id", "id", name="uq_vehicle_org_id"),
        sa.CheckConstraint("(status='blocked') = (block_id IS NOT NULL)", name="block"),
        sa.CheckConstraint(
            "status IN ('in_service','blocked','retired')", name="status"
        ),
        sa.CheckConstraint(
            "kind IN ('car','van','bus','motorcycle','truck','tractor','fire_vehicle','trailer','other')",
            name="kind",
        ),
        sa.Index("ix_vehicle_status_kind", "organisation_id", "status", "kind"),
        sa.Index("ix_vehicle_kind", "organisation_id", "kind"),
        sa.Index("ix_vehicle_service_due_on", "organisation_id", "service_due_on"),
        sa.Index("ix_vehicle_licence_until", "organisation_id", "licence_until"),
        sa.Index("ix_vehicle_insurance_until", "organisation_id", "insurance_until"),
        sa.Index(
            "ix_vehicle_number",
            "organisation_id",
            sa.text("lower(number)"),
            unique=True,
        ),
        {"schema": "fleet"},
    )
    id: Mapped[UUID] = mapped_column(sa.Uuid(), primary_key=True, default=uuid4)
    organisation_id: Mapped[str] = mapped_column(
        sa.String(100), sa.ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    number: Mapped[str] = mapped_column(sa.String(40))
    name: Mapped[str] = mapped_column(sa.String(160))
    kind: Mapped[str] = mapped_column(sa.String(24))
    registration: Mapped[str | None] = mapped_column(sa.String(80))
    home_place: Mapped[str] = mapped_column(sa.String(160))
    asset_code: Mapped[str | None] = mapped_column(sa.String(100))
    status: Mapped[str] = mapped_column(sa.String(20), default="in_service")
    blocked_reason: Mapped[str | None] = mapped_column(sa.Text())
    block_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    blocked_at: Mapped[datetime | None] = mapped_column(sa.DateTime())
    released_at: Mapped[datetime | None] = mapped_column(sa.DateTime())
    #: The event of the last release. A check names the one it was made against.
    release_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    service_due_on: Mapped[date | None] = mapped_column(sa.Date())
    licence_until: Mapped[date | None] = mapped_column(sa.Date())
    insurance_until: Mapped[date | None] = mapped_column(sa.Date())
    service_stage: Mapped[int] = mapped_column(sa.Integer(), default=0)
    licence_stage: Mapped[int] = mapped_column(sa.Integer(), default=0)
    insurance_stage: Mapped[int] = mapped_column(sa.Integer(), default=0)


class Key(Base):
    __tablename__ = "key"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["organisation_id", "vehicle_id"],
            ["fleet.vehicle.organisation_id", "fleet.vehicle.id"],
            name="fk_key_vehicle_id",
        ),
        sa.UniqueConstraint("organisation_id", "id", name="uq_key_org_id"),
        sa.CheckConstraint("status IN ('in','out','lost','retired')", name="status"),
        sa.CheckConstraint(
            "(status='out' AND out_since IS NOT NULL AND ((holder_user_id IS NOT NULL AND holder_name IS NULL AND holder_company IS NULL) OR (holder_user_id IS NULL AND holder_name IS NOT NULL AND holder_company IS NOT NULL))) OR (status<>'out' AND holder_user_id IS NULL AND holder_name IS NULL AND holder_company IS NULL)",
            name="holder",
        ),
        sa.CheckConstraint(
            "(offered_to IS NULL AND offered_at IS NULL AND offer_id IS NULL) OR "
            "(status='out' AND holder_user_id IS NOT NULL AND offered_to IS NOT NULL "
            "AND offered_at IS NOT NULL AND offer_id IS NOT NULL AND offered_to <> holder_user_id)",
            name="offer",
        ),
        sa.Index("ix_key_offered_to", "organisation_id", "offered_to"),
        sa.Index("ix_key_status", "organisation_id", "status"),
        sa.Index("ix_key_holder_user_id", "organisation_id", "holder_user_id"),
        sa.Index("ix_key_due_back_at", "organisation_id", "due_back_at"),
        sa.Index("ix_key_vehicle_id", "organisation_id", "vehicle_id"),
        sa.Index(
            "ix_key_number", "organisation_id", sa.text("lower(number)"), unique=True
        ),
        {"schema": "fleet"},
    )
    id: Mapped[UUID] = mapped_column(sa.Uuid(), primary_key=True, default=uuid4)
    organisation_id: Mapped[str] = mapped_column(
        sa.String(100), sa.ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    number: Mapped[str] = mapped_column(sa.String(40))
    opens: Mapped[str | None] = mapped_column(sa.Text())
    note: Mapped[str | None] = mapped_column(sa.Text())
    vehicle_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    status: Mapped[str] = mapped_column(sa.String(16), default="in")
    holder_user_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    holder_name: Mapped[str | None] = mapped_column(sa.String(160))
    holder_company: Mapped[str | None] = mapped_column(sa.String(160))
    offered_to: Mapped[UUID | None] = mapped_column(sa.Uuid())
    offered_at: Mapped[datetime | None] = mapped_column(sa.DateTime())
    #: The event of the present offer; an answer names it.
    offer_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    out_since: Mapped[datetime | None] = mapped_column(sa.DateTime())
    due_back_at: Mapped[datetime | None] = mapped_column(sa.DateTime())
    signed_out_by: Mapped[UUID | None] = mapped_column(sa.Uuid())
    loan_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    reminded_due: Mapped[datetime | None] = mapped_column(sa.DateTime())
    #: The event that last moved the key. A handover keeps the loan and changes this.
    custody_id: Mapped[UUID | None] = mapped_column(sa.Uuid())


class KeyEvent(Base):
    __tablename__ = "key_event"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["organisation_id", "key_id"],
            ["fleet.key.organisation_id", "fleet.key.id"],
            name="fk_key_event_key_id",
        ),
        sa.CheckConstraint(
            "action IN ('signed_out','offered','declined','withdrawn','handed_over','taken_back','reported_lost','found','changed','retired')",
            name="action",
        ),
        sa.Index(
            "ix_key_event_key_id_recorded_at",
            "organisation_id",
            "key_id",
            "recorded_at",
        ),
        sa.Index(
            "ix_key_event_loan_id_action_recorded_at",
            "organisation_id",
            "loan_id",
            "action",
            "recorded_at",
        ),
        {"schema": "fleet"},
    )
    id: Mapped[UUID] = mapped_column(sa.Uuid(), primary_key=True, default=uuid4)
    organisation_id: Mapped[str] = mapped_column(
        sa.String(100), sa.ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    key_id: Mapped[UUID] = mapped_column(sa.Uuid())
    loan_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    action: Mapped[str] = mapped_column(sa.String(24))
    holder_user_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    holder_name: Mapped[str | None] = mapped_column(sa.String(160))
    holder_company: Mapped[str | None] = mapped_column(sa.String(160))
    recorded_by: Mapped[UUID] = mapped_column(sa.Uuid())
    recorded_at: Mapped[datetime] = mapped_column(sa.DateTime())
    client_key: Mapped[UUID | None] = mapped_column(sa.Uuid())
    request_hash: Mapped[str | None] = mapped_column(sa.String(64))
    client_time: Mapped[datetime | None] = mapped_column(sa.DateTime())
    note: Mapped[str | None] = mapped_column(sa.Text())
    offered_to: Mapped[UUID | None] = mapped_column(sa.Uuid())
    holder_removed_at: Mapped[datetime | None] = mapped_column(sa.DateTime())


class VehicleEvent(Base):
    __tablename__ = "vehicle_event"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["organisation_id", "vehicle_id"],
            ["fleet.vehicle.organisation_id", "fleet.vehicle.id"],
            name="fk_vehicle_event_vehicle_id",
        ),
        sa.CheckConstraint(
            "action IN ('blocked','released','retired','dates_changed','changed')",
            name="action",
        ),
        sa.Index(
            "ix_vehicle_event_vehicle_id_recorded_at",
            "organisation_id",
            "vehicle_id",
            "recorded_at",
        ),
        {"schema": "fleet"},
    )
    id: Mapped[UUID] = mapped_column(sa.Uuid(), primary_key=True, default=uuid4)
    organisation_id: Mapped[str] = mapped_column(
        sa.String(100), sa.ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    vehicle_id: Mapped[UUID] = mapped_column(sa.Uuid())
    action: Mapped[str] = mapped_column(sa.String(24))
    recorded_by: Mapped[UUID] = mapped_column(sa.Uuid())
    recorded_at: Mapped[datetime] = mapped_column(sa.DateTime())
    client_key: Mapped[UUID | None] = mapped_column(sa.Uuid())
    request_hash: Mapped[str | None] = mapped_column(sa.String(64))
    client_time: Mapped[datetime | None] = mapped_column(sa.DateTime())
    reason: Mapped[str | None] = mapped_column(sa.Text())
    date_field: Mapped[str | None] = mapped_column(sa.String(24))
    old_date: Mapped[date | None] = mapped_column(sa.Date())
    new_date: Mapped[date | None] = mapped_column(sa.Date())
    text_field: Mapped[str | None] = mapped_column(sa.String(24))
    old_text: Mapped[str | None] = mapped_column(sa.String(160))
    new_text: Mapped[str | None] = mapped_column(sa.String(160))


class VehicleCheck(Base):
    __tablename__ = "vehicle_check"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["organisation_id", "vehicle_id"],
            ["fleet.vehicle.organisation_id", "fleet.vehicle.id"],
            name="fk_vehicle_check_vehicle_id",
        ),
        sa.UniqueConstraint("organisation_id", "id", name="uq_vehicle_check_org_id"),
        sa.CheckConstraint("result IN ('passed','faults','failed')", name="result"),
        sa.Index(
            "ix_vehicle_check_vehicle_id_effective_at",
            "organisation_id",
            "vehicle_id",
            "effective_at",
        ),
        sa.Index(
            "ix_vehicle_check_check_day_vehicle_id_effective_at",
            "organisation_id",
            "check_day",
            "vehicle_id",
            "effective_at",
        ),
        sa.Index(
            "ix_vehicle_check_vehicle_id_odometer_km",
            "organisation_id",
            "vehicle_id",
            "odometer_km",
        ),
        {"schema": "fleet"},
    )
    id: Mapped[UUID] = mapped_column(sa.Uuid(), primary_key=True, default=uuid4)
    organisation_id: Mapped[str] = mapped_column(
        sa.String(100), sa.ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    vehicle_id: Mapped[UUID] = mapped_column(sa.Uuid())
    checked_by: Mapped[UUID] = mapped_column(sa.Uuid())
    received_at: Mapped[datetime] = mapped_column(sa.DateTime())
    effective_at: Mapped[datetime] = mapped_column(sa.DateTime())
    check_day: Mapped[date | None] = mapped_column(sa.Date())
    client_key: Mapped[UUID] = mapped_column(sa.Uuid())
    request_hash: Mapped[str] = mapped_column(sa.String(64))
    client_time: Mapped[datetime] = mapped_column(sa.DateTime())
    list_version: Mapped[int] = mapped_column(sa.Integer())
    release_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    odometer_km: Mapped[int | None] = mapped_column(sa.Integer())
    odometer_corrected: Mapped[bool] = mapped_column(sa.Boolean())
    note: Mapped[str | None] = mapped_column(sa.Text())
    answers: Mapped[list[dict[str, str | None]]] = mapped_column(JSONB())
    result: Mapped[str] = mapped_column(sa.String(16))


class Defect(Base):
    __tablename__ = "defect"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["organisation_id", "vehicle_id"],
            ["fleet.vehicle.organisation_id", "fleet.vehicle.id"],
            name="fk_defect_vehicle_id",
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id", "check_id"],
            ["fleet.vehicle_check.organisation_id", "fleet.vehicle_check.id"],
            name="fk_defect_check_id",
        ),
        sa.CheckConstraint("status IN ('open','repaired')", name="status"),
        sa.CheckConstraint("work_order_status ~ '^[a-z_]+$'", name="work_order_status"),
        sa.Index(
            "ix_defect_vehicle_id_status_safety",
            "organisation_id",
            "vehicle_id",
            "status",
            "safety",
        ),
        sa.Index(
            "ix_defect_status_safety_reported_at",
            "organisation_id",
            "status",
            "safety",
            "reported_at",
        ),
        sa.Index("ix_defect_check_id", "organisation_id", "check_id"),
        sa.Index(
            "uq_defect_open_point",
            "organisation_id",
            "vehicle_id",
            "point",
            unique=True,
            postgresql_where=sa.text("status = 'open'"),
        ),
        {"schema": "fleet"},
    )
    id: Mapped[UUID] = mapped_column(sa.Uuid(), primary_key=True, default=uuid4)
    organisation_id: Mapped[str] = mapped_column(
        sa.String(100), sa.ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    vehicle_id: Mapped[UUID] = mapped_column(sa.Uuid())
    check_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    point: Mapped[str | None] = mapped_column(sa.String(64))
    safety: Mapped[bool] = mapped_column(sa.Boolean())
    status: Mapped[str] = mapped_column(sa.String(16), default="open")
    reported_by: Mapped[UUID] = mapped_column(sa.Uuid())
    reported_at: Mapped[datetime] = mapped_column(sa.DateTime())
    client_key: Mapped[UUID | None] = mapped_column(sa.Uuid())
    request_hash: Mapped[str | None] = mapped_column(sa.String(64))
    client_time: Mapped[datetime | None] = mapped_column(sa.DateTime())
    note: Mapped[str] = mapped_column(sa.Text())
    repaired_by: Mapped[UUID | None] = mapped_column(sa.Uuid())
    repaired_at: Mapped[datetime | None] = mapped_column(sa.DateTime())
    repair_note: Mapped[str | None] = mapped_column(sa.Text())
    request_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    #: How many work orders were asked for; the newest request carries this number.
    work_order_requests: Mapped[int] = mapped_column(default=0)
    work_order_id: Mapped[str | None] = mapped_column(sa.String(100))
    work_order_number: Mapped[str | None] = mapped_column(sa.String(100))
    work_order_status: Mapped[str] = mapped_column(sa.String(40), default="not_asked")
    work_order_version: Mapped[int | None] = mapped_column(sa.BigInteger())
    work_order_repaired_by: Mapped[UUID | None] = mapped_column(sa.Uuid())
    work_order_repaired_at: Mapped[datetime | None] = mapped_column(sa.DateTime())
    #: Who has the order now, when it is one person.
    work_order_assigned_to: Mapped[UUID | None] = mapped_column(sa.Uuid())
    #: Everybody the work orders of this fault named, with the time: an order sent back
    #: and repaired by somebody else keeps the first person here.
    work_order_repairs: Mapped[list[dict[str, str]]] = mapped_column(
        JSONB(), default=list, server_default=sa.text("'[]'::jsonb")
    )
    work_order_reason: Mapped[str | None] = mapped_column(sa.Text())

    @property
    def point_label(self) -> str | None:
        return check_lists.LABELS.get(self.point, self.point) if self.point else None


class KeyWithTenant(Base):
    __tablename__ = "key_with_tenant"
    __table_args__ = (
        sa.Index(
            "ix_key_with_tenant_number", "organisation_id", sa.text("lower(number)")
        ),
        {"schema": "fleet"},
    )
    organisation_id: Mapped[str] = mapped_column(
        sa.String(100),
        sa.ForeignKey("org.organisation.id", ondelete="CASCADE"),
        primary_key=True,
    )
    item_id: Mapped[str] = mapped_column(sa.String(100), primary_key=True)
    number: Mapped[str] = mapped_column(sa.String(40))
    tenancy_id: Mapped[str] = mapped_column(sa.String(100))
    out_at: Mapped[datetime | None] = mapped_column(sa.DateTime())
    back_at: Mapped[datetime | None] = mapped_column(sa.DateTime())


class PhoneRequest(Base):
    __tablename__ = "phone_request"
    __table_args__ = (
        sa.Index("ix_phone_request_created_at", "organisation_id", "created_at"),
        {"schema": "fleet"},
    )
    created_at: Mapped[datetime] = mapped_column(sa.DateTime())
    organisation_id: Mapped[str] = mapped_column(
        sa.String(100),
        sa.ForeignKey("org.organisation.id", ondelete="CASCADE"),
        primary_key=True,
    )
    client_key: Mapped[UUID] = mapped_column(sa.Uuid(), primary_key=True)
    request_hash: Mapped[str] = mapped_column(sa.String(64))
    result_id: Mapped[UUID] = mapped_column(sa.Uuid())
