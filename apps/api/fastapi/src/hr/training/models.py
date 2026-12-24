import uuid
from datetime import date, datetime

import sqlalchemy as sa
from sqlalchemy import ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now


class TrainingRecord(Base):
    """A historical training outcome; corrections archive and replace the record."""

    __tablename__ = "training_record"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["department_id", "organisation_id"],
            ["hr.department.id", "hr.department.organisation_id"],
            name="fk_training_department_org",
        ),
        sa.CheckConstraint(
            "result IN ('completed', 'attended', 'failed')", name="ck_training_result"
        ),
        sa.CheckConstraint(
            "expires_on IS NULL OR (result = 'completed' AND expires_on >= completed_on)",
            name="ck_training_expiry",
        ),
        {"schema": "hr"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("hr.organisation.id"), index=True
    )
    department_id: Mapped[str] = mapped_column(String(100))
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"), index=True)
    course_name: Mapped[str] = mapped_column(String(200))
    provider: Mapped[str] = mapped_column(String(200))
    completed_on: Mapped[date]
    result: Mapped[str] = mapped_column(String(20))
    expires_on: Mapped[date | None]
    notes: Mapped[str | None] = mapped_column(String(2000), nullable=True)
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"))
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    archived_at: Mapped[datetime | None]
    archived_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id"), nullable=True
    )
    archive_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)


class TrainingRequirement(Base):
    """One course that a department, or one position in it, needs.

    Ended, never deleted: the row says what was asked of people at the time.
    ``position_key`` is empty for a rule that covers the whole department.
    """

    __tablename__ = "training_requirement"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["department_id", "organisation_id"],
            ["hr.department.id", "hr.department.organisation_id"],
            name="fk_training_requirement_department_org",
        ),
        sa.CheckConstraint(
            "valid_months IS NULL OR valid_months BETWEEN 1 AND 120",
            name="ck_training_requirement_valid_months",
        ),
        sa.Index(
            "ix_training_requirement_department_org",
            "department_id",
            "organisation_id",
        ),
        sa.Index(
            "uq_training_requirement_active",
            "department_id",
            "position_key",
            "course_key",
            unique=True,
            postgresql_where=sa.text("ended_at IS NULL"),
        ),
        {"schema": "hr"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("hr.organisation.id"), index=True
    )
    department_id: Mapped[str] = mapped_column(String(100))
    position: Mapped[str | None] = mapped_column(String(150), nullable=True)
    position_key: Mapped[str] = mapped_column(String(300), default="")
    course_name: Mapped[str] = mapped_column(String(200))
    course_key: Mapped[str] = mapped_column(String(400))
    valid_months: Mapped[int | None]
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"), index=True)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now)
    ended_at: Mapped[datetime | None]
    ended_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id"), nullable=True, index=True
    )
