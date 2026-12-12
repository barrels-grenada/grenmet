"""Janitorial tables use separate metadata; main-database Alembic must not see them.

Migrations are hand-written in ``migrations/versions``; these models mirror them.
The v1 ``/janitorial/spec`` query in ``router.py`` reads with raw SQL and needs
no model. User ids are Barrels Login UUIDs with no cross-database foreign key.
"""

from datetime import date, datetime, time
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import (
    Date,
    DateTime,
    FetchedValue,
    ForeignKey,
    Index,
    MetaData,
    Text,
    Time,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ENUM, JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

janitorial_metadata = MetaData()


class JanitorialModel(DeclarativeBase):
    """Declarative base for the independently migrated janitorial database."""

    metadata = janitorial_metadata


def _now() -> Mapped[datetime]:
    return mapped_column(DateTime(timezone=True), server_default=func.now())


class Site(JanitorialModel):
    __tablename__ = "sites"
    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(Text, unique=True)
    name: Mapped[str] = mapped_column(Text)
    sort_order: Mapped[int] = mapped_column(default=0)
    active: Mapped[bool] = mapped_column(default=True)
    #: Main-database organisation that is the client of this site; empty until set
    #: (``PUT /sites/{id}/client``).
    client_organisation_id: Mapped[str | None] = mapped_column(Text)
    revision: Mapped[int] = mapped_column(default=1)


class Building(JanitorialModel):
    __tablename__ = "buildings"
    id: Mapped[int] = mapped_column(primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"))
    name: Mapped[str] = mapped_column(Text)
    code: Mapped[str] = mapped_column(Text, unique=True)
    kind: Mapped[str] = mapped_column(Text, default="other")
    sort_order: Mapped[int] = mapped_column(default=0)
    active: Mapped[bool] = mapped_column(default=True)
    revision: Mapped[int] = mapped_column(default=1)


class Section(JanitorialModel):
    __tablename__ = "sections"
    id: Mapped[int] = mapped_column(primary_key=True)
    building_id: Mapped[int] = mapped_column(ForeignKey("buildings.id"))
    name: Mapped[str] = mapped_column(Text)
    note: Mapped[str | None] = mapped_column(Text)
    sort_order: Mapped[int] = mapped_column(default=0)
    active: Mapped[bool] = mapped_column(default=True)
    revision: Mapped[int] = mapped_column(default=1)


class Area(JanitorialModel):
    __tablename__ = "areas"
    id: Mapped[int] = mapped_column(primary_key=True)
    building_id: Mapped[int] = mapped_column(ForeignKey("buildings.id"))
    section_id: Mapped[int | None] = mapped_column(ForeignKey("sections.id"))
    name: Mapped[str] = mapped_column(Text)
    # Filled by the ``areas_defaults`` trigger when omitted on insert.
    code: Mapped[str] = mapped_column(Text, unique=True, server_default=FetchedValue())
    space_type: Mapped[str] = mapped_column(Text, server_default=FetchedValue())
    cleanliness_level: Mapped[int | None] = mapped_column(server_default=FetchedValue())
    quantity: Mapped[int] = mapped_column(default=1)
    sort_order: Mapped[int] = mapped_column(default=0)
    active: Mapped[bool] = mapped_column(default=True)
    revision: Mapped[int] = mapped_column(default=1)


class Activity(JanitorialModel):
    __tablename__ = "activities"
    id: Mapped[int] = mapped_column(primary_key=True)
    slug: Mapped[str] = mapped_column(Text, unique=True)
    name: Mapped[str] = mapped_column(Text)


class AreaTask(JanitorialModel):
    __tablename__ = "area_tasks"
    id: Mapped[int] = mapped_column(primary_key=True)
    area_id: Mapped[int] = mapped_column(ForeignKey("areas.id"))
    activity_id: Mapped[int] = mapped_column(ForeignKey("activities.id"))
    freq_count: Mapped[int]
    freq_period_value: Mapped[int]
    freq_period_unit: Mapped[str] = mapped_column(
        ENUM("minute", "day", name="period_unit", create_type=False)
    )
    mode: Mapped[str | None] = mapped_column(Text)
    sort_order: Mapped[int] = mapped_column(default=0)
    active: Mapped[bool] = mapped_column(default=True)
    revision: Mapped[int] = mapped_column(default=1)


class Contractor(JanitorialModel):
    __tablename__ = "contractors"
    __table_args__ = (
        Index(
            "contractors_organisation_id_key",
            "organisation_id",
            unique=True,
            postgresql_where=text("organisation_id IS NOT NULL"),
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    name: Mapped[str] = mapped_column(Text, unique=True)
    active: Mapped[bool] = mapped_column(default=True)
    #: Main-database organisation that owns this contractor's uploads; empty until
    #: linked (``PUT /contractors/{id}/organisation``), and a cleaner without one
    #: cannot attach a photo (fail closed). One contractor per organisation.
    organisation_id: Mapped[str | None] = mapped_column(Text)
    revision: Mapped[int] = mapped_column(default=1)
    created_by: Mapped[UUID]
    created_at: Mapped[datetime] = _now()
    updated_at: Mapped[datetime] = _now()


class ContractorSite(JanitorialModel):
    """A contractor serving a site between two dates (``ends_on`` empty: ongoing)."""

    __tablename__ = "contractor_sites"
    __table_args__ = (
        UniqueConstraint("contractor_id", "site_id", name="contractor_sites_pair_key"),
        Index("contractor_sites_site_idx", "site_id"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    contractor_id: Mapped[UUID] = mapped_column(ForeignKey("contractors.id"))
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"))
    starts_on: Mapped[date] = mapped_column(Date)
    ends_on: Mapped[date | None] = mapped_column(Date)
    revision: Mapped[int] = mapped_column(default=1)
    created_by: Mapped[UUID]
    created_at: Mapped[datetime] = _now()
    updated_at: Mapped[datetime] = _now()


class Staff(JanitorialModel):
    __tablename__ = "staff"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(unique=True)
    contractor_id: Mapped[UUID] = mapped_column(ForeignKey("contractors.id"))
    role: Mapped[str] = mapped_column(Text)
    badge_no: Mapped[str | None] = mapped_column(Text)
    active: Mapped[bool] = mapped_column(default=True)
    revision: Mapped[int] = mapped_column(default=1)
    created_by: Mapped[UUID]
    created_at: Mapped[datetime] = _now()
    updated_at: Mapped[datetime] = _now()


class BuildingGrant(JanitorialModel):
    __tablename__ = "building_grants"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID]
    building_id: Mapped[int] = mapped_column(ForeignKey("buildings.id"))
    granted_by: Mapped[UUID]
    granted_at: Mapped[datetime] = _now()
    revoked_by: Mapped[UUID | None]
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ShiftPattern(JanitorialModel):
    __tablename__ = "shift_patterns"
    id: Mapped[int] = mapped_column(primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"))
    name: Mapped[str] = mapped_column(Text)
    starts_at: Mapped[time] = mapped_column(Time)
    ends_at: Mapped[time] = mapped_column(Time)
    sort_order: Mapped[int] = mapped_column(default=0)
    active: Mapped[bool] = mapped_column(default=True)
    revision: Mapped[int] = mapped_column(default=1)


class Zone(JanitorialModel):
    __tablename__ = "zones"
    id: Mapped[int] = mapped_column(primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"))
    name: Mapped[str] = mapped_column(Text)
    active: Mapped[bool] = mapped_column(default=True)
    revision: Mapped[int] = mapped_column(default=1)


class ZoneArea(JanitorialModel):
    __tablename__ = "zone_areas"
    zone_id: Mapped[int] = mapped_column(ForeignKey("zones.id"), primary_key=True)
    area_id: Mapped[int] = mapped_column(ForeignKey("areas.id"), primary_key=True)


class ShiftAssignment(JanitorialModel):
    __tablename__ = "shift_assignments"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    work_date: Mapped[date] = mapped_column(Date)
    shift_pattern_id: Mapped[int] = mapped_column(ForeignKey("shift_patterns.id"))
    staff_id: Mapped[UUID] = mapped_column(ForeignKey("staff.id"))
    zone_id: Mapped[int] = mapped_column(ForeignKey("zones.id"))
    status: Mapped[str] = mapped_column(Text, default="scheduled")
    note: Mapped[str | None] = mapped_column(Text)
    revision: Mapped[int] = mapped_column(default=1)
    created_by: Mapped[UUID]
    created_at: Mapped[datetime] = _now()
    updated_at: Mapped[datetime] = _now()


class ChangeEvent(JanitorialModel):
    __tablename__ = "change_events"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    entity: Mapped[str] = mapped_column(Text)
    entity_id: Mapped[str] = mapped_column(Text)
    revision: Mapped[int]
    action: Mapped[str] = mapped_column(Text)
    actor_id: Mapped[UUID]
    recorded_at: Mapped[datetime] = _now()
    changes: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)


class Visit(JanitorialModel):
    """One cleaner at one area; both times come from the database clock."""

    __tablename__ = "visits"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    area_id: Mapped[int] = mapped_column(ForeignKey("areas.id"))
    staff_id: Mapped[UUID] = mapped_column(ForeignKey("staff.id"))
    shift_assignment_id: Mapped[UUID] = mapped_column(
        ForeignKey("shift_assignments.id")
    )
    #: The phone outbox's key: a retry of the same start answers with this row.
    idempotency_key: Mapped[str | None] = mapped_column(Text)
    started_at: Mapped[datetime] = _now()
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ShiftClockIn(JanitorialModel):
    """A cleaner's clock-in on one shift assignment; the time is the database clock."""

    __tablename__ = "shift_clock_ins"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    shift_assignment_id: Mapped[UUID] = mapped_column(
        ForeignKey("shift_assignments.id"), unique=True
    )
    staff_id: Mapped[UUID] = mapped_column(ForeignKey("staff.id"))
    idempotency_key: Mapped[str | None] = mapped_column(Text)
    clocked_in_at: Mapped[datetime] = _now()
    #: The phone's clock, kept as evidence only.
    device_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Problem(JanitorialModel):
    """A problem at an area, from a cleaner or through the area's public QR label."""

    __tablename__ = "problems"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    area_id: Mapped[int] = mapped_column(ForeignKey("areas.id"))
    category: Mapped[str] = mapped_column(Text)
    description: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, default="open")
    source: Mapped[str] = mapped_column(Text)
    #: Keyed hash of a public sender's address (IPv6 grouped per /64), to cap reports
    #: per address; cleared once the report is over an hour old.
    reporter_key: Mapped[str | None] = mapped_column(Text)
    reported_by_staff_id: Mapped[UUID | None] = mapped_column(ForeignKey("staff.id"))
    shift_assignment_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("shift_assignments.id")
    )
    #: The phone outbox's key: a retry of the same report answers with this row.
    idempotency_key: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _now()
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    resolved_by: Mapped[UUID | None]
    resolution_note: Mapped[str | None] = mapped_column(Text)


class ProofPhoto(JanitorialModel):
    """A storage upload attached to one visit or one problem (the id only)."""

    __tablename__ = "proof_photos"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    visit_id: Mapped[UUID | None] = mapped_column(ForeignKey("visits.id"))
    problem_id: Mapped[UUID | None] = mapped_column(ForeignKey("problems.id"))
    file_id: Mapped[UUID] = mapped_column(unique=True)
    organisation_id: Mapped[str] = mapped_column(Text)
    added_by_staff_id: Mapped[UUID] = mapped_column(ForeignKey("staff.id"))
    created_at: Mapped[datetime] = _now()
