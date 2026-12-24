"""Main database. A composite foreign key keeps each child in its parent's organisation."""

import uuid
from datetime import date, datetime
from decimal import Decimal
from enum import Enum

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import ExcludeConstraint
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now


class TenancyStatus(str, Enum):
    DRAFT = "draft"
    ACTIVE = "active"
    ENDING = "ending"
    ENDED = "ended"


OCCUPYING = (TenancyStatus.ACTIVE.value, TenancyStatus.ENDING.value)


class TenancyUnitKind(str, Enum):
    OFFICE = "office"
    SHOP = "shop"
    COUNTER = "counter"
    STORAGE = "storage"
    CARGO = "cargo"
    LAND = "land"
    OTHER = "other"


class TenancyDocumentKind(str, Enum):
    AGREEMENT = "agreement"
    INSURANCE = "insurance"
    OTHER = "other"


class TenancyItemKind(str, Enum):
    KEY = "key"
    EQUIPMENT = "equipment"


class TenancyHandoverKind(str, Enum):
    IN = "move-in"
    OUT = "move-out"


class Unit(Base):
    __tablename__ = "unit"
    __table_args__ = (
        sa.UniqueConstraint("organisation_id", "id", name="unit_org_id"),
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        sa.UniqueConstraint("organisation_id", "code", name="unit_org_code"),
        sa.CheckConstraint(
            "kind IN ('office','shop','counter','storage','cargo','land','other')",
            name="kind",
        ),
        sa.CheckConstraint("size_m2 > 0", name="size"),
        {"schema": "tenancies"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(sa.String(100))
    code: Mapped[str] = mapped_column(sa.String(40))
    name: Mapped[str] = mapped_column(sa.String(160))
    kind: Mapped[str] = mapped_column(sa.String(20))
    site: Mapped[str] = mapped_column(sa.String(120))
    place: Mapped[str] = mapped_column(sa.String(200))
    size_m2: Mapped[Decimal | None] = mapped_column(sa.Numeric(12, 2))
    in_use: Mapped[bool]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class Tenant(Base):
    __tablename__ = "tenant"
    __table_args__ = (
        sa.UniqueConstraint("organisation_id", "id", name="tenant_org_id"),
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        {"schema": "tenancies"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(sa.String(100))
    company_name: Mapped[str] = mapped_column(sa.String(200))
    activity: Mapped[str] = mapped_column(sa.String(240))
    contacts: Mapped[list[dict[str, str | None]]] = mapped_column(sa.JSON())
    active: Mapped[bool]
    contact_revision: Mapped[int] = mapped_column(default=1)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class Tenancy(Base):
    __tablename__ = "tenancy"
    __table_args__ = (
        sa.UniqueConstraint("organisation_id", "id", name="tenancy_org_id"),
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id", "unit_id"],
            ["tenancies.unit.organisation_id", "tenancies.unit.id"],
            name="tenancy_unit_fk",
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id", "tenant_id"],
            ["tenancies.tenant.organisation_id", "tenancies.tenant.id"],
            name="tenancy_tenant_fk",
        ),
        sa.CheckConstraint("start_date < end_date", name="period"),
        sa.CheckConstraint("notice_days >= 0", name="notice"),
        sa.CheckConstraint(
            "status IN ('draft','active','ending','ended')", name="status"
        ),
        ExcludeConstraint(
            ("unit_id", "="),
            (sa.text("daterange(start_date, end_date, '[)')"), "&&"),
            name="tenancy_no_overlap",
            using="gist",
            where=sa.text("status IN ('active', 'ending')"),
        ),
        sa.Index("tenancy_org_unit_idx", "organisation_id", "unit_id"),
        sa.Index("tenancy_org_tenant_idx", "organisation_id", "tenant_id"),
        sa.Index("tenancy_end_idx", "end_date"),
        {"schema": "tenancies"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(sa.String(100))
    unit_id: Mapped[uuid.UUID]
    tenant_id: Mapped[uuid.UUID]
    start_date: Mapped[date]
    end_date: Mapped[date]
    notice_days: Mapped[int]
    status: Mapped[str] = mapped_column(
        sa.String(12), default=TenancyStatus.DRAFT.value
    )
    end_reason: Mapped[str | None] = mapped_column(sa.String(500))
    ended_on: Mapped[date | None]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class TenancyDocument(Base):
    __tablename__ = "document"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id", "tenancy_id"],
            ["tenancies.tenancy.organisation_id", "tenancies.tenancy.id"],
            name="document_tenancy_fk",
        ),
        sa.CheckConstraint("kind IN ('agreement','insurance','other')", name="kind"),
        sa.CheckConstraint(
            "kind <> 'insurance' OR expiry_date IS NOT NULL", name="expiry"
        ),
        sa.CheckConstraint(
            "(withdrawn_at IS NULL) = (withdrawn_reason IS NULL)", name="withdrawal"
        ),
        sa.Index(
            "document_file_once",
            "organisation_id",
            "tenancy_id",
            "file_id",
            unique=True,
            postgresql_where=sa.text("withdrawn_at IS NULL"),
        ),
        sa.Index("document_org_tenancy_idx", "organisation_id", "tenancy_id"),
        sa.Index("document_expiry_idx", "expiry_date"),
        sa.Index("document_file_idx", "file_id"),
        {"schema": "tenancies"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(sa.String(100))
    tenancy_id: Mapped[uuid.UUID]
    file_id: Mapped[uuid.UUID]
    kind: Mapped[str] = mapped_column(sa.String(20))
    expiry_date: Mapped[date | None]
    withdrawn_at: Mapped[datetime | None]
    withdrawn_reason: Mapped[str | None] = mapped_column(sa.String(500))
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class HandoverTemplate(Base):
    __tablename__ = "template"
    __table_args__ = (
        sa.UniqueConstraint("organisation_id", "id", name="template_org_id"),
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        {"schema": "tenancies"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(sa.String(100))
    name: Mapped[str] = mapped_column(sa.String(120))
    lines: Mapped[list[dict[str, str | None]]] = mapped_column(sa.JSON())
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class Handover(Base):
    __tablename__ = "handover"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id", "tenancy_id"],
            ["tenancies.tenancy.organisation_id", "tenancies.tenancy.id"],
            name="handover_tenancy_fk",
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id", "template_id"],
            ["tenancies.template.organisation_id", "tenancies.template.id"],
            name="handover_template_fk",
        ),
        sa.UniqueConstraint(
            "organisation_id", "tenancy_id", "kind", name="handover_org_tenancy_id_kind"
        ),
        sa.CheckConstraint("kind IN ('move-in','move-out')", name="kind"),
        sa.CheckConstraint(
            "num_nonnulls(confirmed_at, confirmed_by, officer, representative) IN (0, 4)",
            name="confirmation",
        ),
        sa.Index("handover_org_template_idx", "organisation_id", "template_id"),
        {"schema": "tenancies"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(sa.String(100))
    tenancy_id: Mapped[uuid.UUID]
    template_id: Mapped[uuid.UUID]
    kind: Mapped[str] = mapped_column(sa.String(12))
    lines: Mapped[list[dict[str, str | None]]] = mapped_column(sa.JSON())
    #: Goes up with every save of the conditions; a confirmation names the one it read.
    revision: Mapped[int] = mapped_column(default=0)
    recorded_by: Mapped[uuid.UUID | None]
    officer: Mapped[str | None] = mapped_column(sa.String(120))
    representative: Mapped[str | None] = mapped_column(sa.String(120))
    confirmed_at: Mapped[datetime | None]
    confirmed_by: Mapped[uuid.UUID | None]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class IssuedItem(Base):
    __tablename__ = "issued_item"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id", "tenancy_id"],
            ["tenancies.tenancy.organisation_id", "tenancies.tenancy.id"],
            name="issued_item_tenancy_fk",
        ),
        sa.CheckConstraint("quantity > 0", name="quantity"),
        sa.CheckConstraint("kind IN ('key','equipment')", name="kind"),
        sa.CheckConstraint("kind <> 'key' OR number IS NOT NULL", name="key_number"),
        sa.CheckConstraint("number IS NULL OR quantity = 1", name="numbered_single"),
        sa.CheckConstraint("(lost_at IS NULL) = (lost_reason IS NULL)", name="loss"),
        sa.Index(
            "issued_item_number_out",
            "organisation_id",
            "number",
            unique=True,
            postgresql_where=sa.text("returned_at IS NULL AND number IS NOT NULL"),
        ),
        sa.Index("issued_item_org_tenancy_idx", "organisation_id", "tenancy_id"),
        {"schema": "tenancies"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(sa.String(100))
    tenancy_id: Mapped[uuid.UUID]
    kind: Mapped[str] = mapped_column(sa.String(12))
    number: Mapped[str | None] = mapped_column(sa.String(40))
    description: Mapped[str] = mapped_column(sa.String(160))
    quantity: Mapped[int]
    issued_to: Mapped[str] = mapped_column(sa.String(120))
    issued_at: Mapped[datetime] = mapped_column(default=utc_now)
    returned_at: Mapped[datetime | None]
    lost_at: Mapped[datetime | None]
    lost_reason: Mapped[str | None] = mapped_column(sa.String(500))
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
