"""The staff directory: organisations, departments, grades and employment.

A platform module (ADR-0077, ADR-0078): sign-in, notifications, baseline,
profile images and any product read who is employed where from here, never
from the HR product. The tables stay in the ``hr`` schema (moved from
``src/hr/models.py`` without a migration, #2873 slice 2); HR re-exports these
names so its own code is unchanged.
"""

import uuid
from datetime import date, datetime
from enum import Enum

import sqlalchemy as sa
from sqlalchemy import ForeignKey, String, false
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now


class EmploymentType(str, Enum):
    FULL_TIME = "FULL_TIME"
    PART_TIME = "PART_TIME"
    CONTRACT = "CONTRACT"
    TEMPORARY = "TEMPORARY"


class EmploymentStatus(str, Enum):
    ACTIVE = "ACTIVE"
    INACTIVE = "INACTIVE"
    TERMINATED = "TERMINATED"


class Organisation(Base):
    __tablename__ = "organisation"
    __table_args__ = {"schema": "hr"}

    id: Mapped[str] = mapped_column(String(100), primary_key=True)
    code: Mapped[str] = mapped_column(String(100), unique=True)
    name: Mapped[str] = mapped_column(String(255))


class Department(Base):
    __tablename__ = "department"
    __table_args__ = (
        sa.UniqueConstraint("id", "organisation_id", name="uq_hr_department_id_org"),
        sa.UniqueConstraint(
            "organisation_id", "code", name="uq_hr_department_org_code"
        ),
        sa.UniqueConstraint(
            "organisation_id", "name", name="uq_hr_department_org_name"
        ),
        {"schema": "hr"},
    )

    id: Mapped[str] = mapped_column(String(100), primary_key=True)
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("hr.organisation.id"), index=True
    )
    code: Mapped[str] = mapped_column(String(100))
    name: Mapped[str] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now)


class Grade(Base):
    """A department's seniority band, in the order the printed roster groups them.

    Grades are department-scoped, like the shift catalog: Meteorology's bands
    (Manager .. Meteorological Cadet) are not ATS's or Security's. `rank` is the
    seniority order used to group and sort staff; `establishment_band` is the
    GAA-wide establishment ladder the band maps onto (Senior Supervisor,
    Supervisor, Professional, ...), carried so authority-wide reporting is a data
    load rather than a migration.
    """

    __tablename__ = "grade"
    __table_args__ = (
        sa.UniqueConstraint(
            "department_id", "code", name="uq_hr_grade_department_code"
        ),
        {"schema": "hr"},
    )

    id: Mapped[str] = mapped_column(String(120), primary_key=True)
    department_id: Mapped[str] = mapped_column(
        ForeignKey("hr.department.id"), index=True
    )
    code: Mapped[str] = mapped_column(String(50))
    label: Mapped[str] = mapped_column(String(150))
    rank: Mapped[int]
    establishment_band: Mapped[str | None] = mapped_column(String(100), nullable=True)
    is_active: Mapped[bool] = mapped_column(default=True)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now)


class EmploymentRecord(Base):
    __tablename__ = "employment_record"
    __table_args__ = (
        sa.Index("ix_hr_employment_record_department_id", "department_id"),
        sa.ForeignKeyConstraint(
            ["department_id", "organisation_id"],
            ["hr.department.id", "hr.department.organisation_id"],
            name="fk_hr_employment_department_org",
        ),
        sa.UniqueConstraint(
            "organisation_id", "employee_number", name="uq_hr_employment_org_number"
        ),
        sa.Index("ix_hr_employment_record_supervisor_id", "supervisor_id"),
        sa.Index("ix_hr_employment_record_status", "status"),
        sa.Index("ix_hr_employment_record_grade_id", "grade_id"),
        sa.CheckConstraint(
            "end_date IS NULL OR start_date IS NULL OR end_date >= start_date",
            name="ck_hr_employment_end_not_before_start",
        ),
        sa.CheckConstraint(
            "rule_worker_type IS NULL OR rule_worker_type IN ('SHIFT', 'NON_SHIFT')",
            name="ck_hr_employment_rule_worker_type",
        ),
        {"schema": "hr"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), unique=True, index=True
    )
    employee_number: Mapped[str | None] = mapped_column(String(50), index=True)
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("hr.organisation.id"), index=True
    )
    department_id: Mapped[str] = mapped_column(ForeignKey("hr.department.id"))
    grade_id: Mapped[str | None] = mapped_column(
        ForeignKey("hr.grade.id", ondelete="SET NULL"), nullable=True
    )
    # What the printed duty roster prints for this person. It is not always the
    # personnel record's initial + surname: a person recorded as "Jane Mary
    # Smith" may print as "M. Smith". Null means "derive it from the personnel
    # record".
    roster_name: Mapped[str | None] = mapped_column(String(60), nullable=True)
    position: Mapped[str | None] = mapped_column(String(150), nullable=True)
    employment_type: Mapped[EmploymentType | None]
    start_date: Mapped[date | None]
    # Last day of employment (#797). Roles work through that day and end at
    # midnight Grenada time: once this date is before today (Grenada time) the
    # record counts as ended for access, and the daily job ends it.
    end_date: Mapped[date | None] = mapped_column(nullable=True)
    continuous_service_date: Mapped[date | None]
    probation_end_date: Mapped[date | None]
    probation_completed_date: Mapped[date | None]
    service_details_source: Mapped[str | None] = mapped_column(
        String(500), nullable=True
    )
    supervisor_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id", ondelete="SET NULL"), nullable=True
    )
    work_location: Mapped[str | None] = mapped_column(String(255), nullable=True)
    status: Mapped[EmploymentStatus] = mapped_column(default=EmploymentStatus.ACTIVE)
    # Roster rules (#380). Covered staff are checked against the union roster
    # rules; HR may turn this off (for example for management). ``rule_worker_type``
    # (SHIFT or NON_SHIFT) overrides the department rule set's worker type; NULL
    # means "use the department's". Edited only with roster.rules.manage.
    union_covered: Mapped[bool] = mapped_column(default=True, server_default=sa.true())
    rule_worker_type: Mapped[str | None] = mapped_column(String(20), nullable=True)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now)

    def is_live(self, today: date) -> bool:
        """Employed for access purposes: ACTIVE and not past its last day (#797)."""
        return self.status == EmploymentStatus.ACTIVE and (
            self.end_date is None or self.end_date >= today
        )


def live_employment_clause(today: date) -> sa.ColumnElement[bool]:
    """SQL form of ``EmploymentRecord.is_live``: ACTIVE with no passed end date."""
    return sa.and_(
        EmploymentRecord.status == EmploymentStatus.ACTIVE,
        sa.or_(EmploymentRecord.end_date.is_(None), EmploymentRecord.end_date >= today),
    )


class StaffCredential(Base):
    """A person's staff credential: number, department and grade at onboarding (#2873: from baseline)."""

    __tablename__ = "staff_credential"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"), primary_key=True)
    number: Mapped[str] = mapped_column(
        String(36), unique=True, default=lambda: f"GAA-{uuid.uuid4().hex.upper()}"
    )
    department_id: Mapped[str] = mapped_column(ForeignKey("hr.department.id"))
    grade_id: Mapped[str] = mapped_column(ForeignKey("hr.grade.id"))
    mailbox_ready: Mapped[bool] = mapped_column(default=False, server_default=false())
    revoked_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class OrganisationUnit(Base):
    """One unit of an organisation chart, tied to one department (#2873: from baseline)."""

    __tablename__ = "organisation_unit"

    id: Mapped[str] = mapped_column(String(100), primary_key=True)
    department_id: Mapped[str] = mapped_column(
        ForeignKey("hr.department.id"), unique=True
    )
    parent_id: Mapped[str | None] = mapped_column(
        ForeignKey("organisation_unit.id"), nullable=True
    )
    source_slide: Mapped[int]


class OrganisationPosition(Base):
    """One post in an organisation chart unit and the post it reports to (#2873: from baseline)."""

    __tablename__ = "organisation_position"

    id: Mapped[str] = mapped_column(String(120), primary_key=True)
    unit_id: Mapped[str] = mapped_column(ForeignKey("organisation_unit.id"), index=True)
    reports_to_position_id: Mapped[str | None] = mapped_column(
        String(120), ForeignKey("organisation_position.id"), nullable=True
    )
    additional_connection_id: Mapped[str | None] = mapped_column(
        String(120), ForeignKey("organisation_position.id"), nullable=True
    )
    grade_code: Mapped[str] = mapped_column(String(50))
    title: Mapped[str] = mapped_column(String(255))
    authorised_posts: Mapped[int | None]
    reported_vacancies: Mapped[int | None]
    source_slide: Mapped[int]
    notes: Mapped[str] = mapped_column(String(2000), default="")
