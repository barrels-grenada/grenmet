import uuid
from datetime import date, datetime
from enum import Enum

import sqlalchemy as sa
from sqlalchemy import ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base

# The staff directory moved to the platform ``staff`` module (#2873 slice 2);
# these names stay importable from here for HR's own code.
from src.staff.models import Department as Department
from src.staff.models import EmploymentRecord as EmploymentRecord
from src.staff.models import EmploymentStatus as EmploymentStatus
from src.staff.models import EmploymentType as EmploymentType
from src.staff.models import Grade as Grade
from src.staff.models import Organisation as Organisation
from src.staff.models import live_employment_clause as live_employment_clause
from src.utils.datetime import utc_now


class RequestStatus(str, Enum):
    DRAFT = "DRAFT"
    SUBMITTED = "SUBMITTED"
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"
    CANCELLED = "CANCELLED"
    # An approver sent the form back to its author with a reason. Unlike
    # REJECTED it is not final: the author edits and resubmits it.
    RETURNED = "RETURNED"


# Statuses in which the author may edit a form and submit it for approval.
EDITABLE_STATUSES = frozenset({RequestStatus.DRAFT, RequestStatus.RETURNED})


class UserStatus(str, Enum):
    ACTIVE = "ACTIVE"
    INACTIVE = "INACTIVE"


class Gender(str, Enum):
    MALE = "MALE"
    FEMALE = "FEMALE"
    OTHER = "OTHER"
    UNSPECIFIED = "UNSPECIFIED"


class Parish(str, Enum):
    """Grenada's six parishes plus its two island dependencies."""

    SAINT_GEORGE = "SAINT_GEORGE"
    SAINT_ANDREW = "SAINT_ANDREW"
    SAINT_DAVID = "SAINT_DAVID"
    SAINT_JOHN = "SAINT_JOHN"
    SAINT_MARK = "SAINT_MARK"
    SAINT_PATRICK = "SAINT_PATRICK"
    CARRIACOU = "CARRIACOU"
    PETITE_MARTINIQUE = "PETITE_MARTINIQUE"


class ShiftPattern(str, Enum):
    ROTATION = "ROTATION"
    FIXED = "FIXED"
    FLEX = "FLEX"


class UserProfile(Base):
    """HR profile extension by user_id. Names come from auth User (canonical source)."""

    __tablename__ = "user_profile"
    __table_args__ = {"schema": "hr"}

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), unique=True, index=True
    )
    phone: Mapped[str | None] = mapped_column(String(30), nullable=True)
    date_of_birth: Mapped[date | None]
    nationality: Mapped[str | None] = mapped_column(String(100), nullable=True)
    gender: Mapped[Gender | None]
    emergency_contact_name: Mapped[str | None] = mapped_column(
        String(255), nullable=True
    )
    emergency_contact_phone: Mapped[str | None] = mapped_column(
        String(30), nullable=True
    )
    emergency_contact_relationship: Mapped[str | None] = mapped_column(
        String(100), nullable=True
    )
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now)


class UserAddress(Base):
    __tablename__ = "user_address"
    __table_args__ = {"schema": "hr"}

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), unique=True, index=True
    )
    line_1: Mapped[str | None] = mapped_column(String(255), nullable=True)
    line_2: Mapped[str | None] = mapped_column(String(255), nullable=True)
    city: Mapped[str | None] = mapped_column(String(100), nullable=True)
    parish: Mapped[Parish | None]
    postal_code: Mapped[str | None] = mapped_column(String(20), nullable=True)
    country: Mapped[str | None] = mapped_column(String(100), default="Grenada")
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now)


class RosterPreference(Base):
    __tablename__ = "roster_preference"
    __table_args__ = {"schema": "hr"}

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), unique=True, index=True
    )
    default_shift_pattern: Mapped[ShiftPattern] = mapped_column(
        default=ShiftPattern.ROTATION
    )
    max_night_shifts_per_month: Mapped[int] = mapped_column(default=6)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now)


class RosterPreferredShift(Base):
    __tablename__ = "roster_preferred_shift"
    __table_args__ = (
        sa.UniqueConstraint(
            "user_id",
            "shift_code",
            name="uq_hr_roster_preferred_shift_user_id_shift_code",
        ),
        {"schema": "hr"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), index=True
    )
    shift_code: Mapped[str] = mapped_column(String(10))
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class RosterRestrictedShift(Base):
    __tablename__ = "roster_restricted_shift"
    __table_args__ = (
        sa.UniqueConstraint(
            "user_id",
            "shift_code",
            name="uq_hr_roster_restricted_shift_user_id_shift_code",
        ),
        {"schema": "hr"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), index=True
    )
    shift_code: Mapped[str] = mapped_column(String(10))
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class LeaveBalance(Base):
    __tablename__ = "leave_balance"
    __table_args__ = (
        sa.UniqueConstraint(
            "user_id", "leave_type", name="uq_hr_leave_balance_user_type"
        ),
        {"schema": "hr"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), index=True
    )
    leave_type: Mapped[str] = mapped_column(String(50))
    balance: Mapped[int] = mapped_column(default=0)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now)


class LeaveCarryOver(Base):
    __tablename__ = "leave_carry_over"
    __table_args__ = (
        sa.UniqueConstraint(
            "user_id",
            "leave_type",
            name="uq_hr_leave_carry_over_user_type",
        ),
        {"schema": "hr"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), index=True
    )
    leave_type: Mapped[str] = mapped_column(String(50))
    days: Mapped[int] = mapped_column(default=0)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now)
