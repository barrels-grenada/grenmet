import uuid
from datetime import date, datetime
from typing import Any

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


class TrainingLesson(Base):
    """One lesson of a department's course on its own work (#1890).

    Ended, never deleted: the levels that people reached name it. Separate from
    ``TrainingRecord``: a certificate ends and is completed or not, a lesson is
    learned step by step from a colleague.
    """

    __tablename__ = "training_lesson"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["department_id", "organisation_id"],
            ["hr.department.id", "hr.department.organisation_id"],
            name="fk_training_lesson_department_org",
        ),
        sa.CheckConstraint(
            "number BETWEEN 1 AND 999", name="ck_training_lesson_number"
        ),
        sa.CheckConstraint(
            "minutes IS NULL OR minutes BETWEEN 1 AND 480",
            name="ck_training_lesson_minutes",
        ),
        sa.Index(
            "ix_training_lesson_department_org", "department_id", "organisation_id"
        ),
        sa.Index(
            "uq_training_lesson_number",
            "department_id",
            "number",
            unique=True,
        ),
        {"schema": "hr"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("hr.organisation.id"), index=True
    )
    department_id: Mapped[str] = mapped_column(String(100))
    number: Mapped[int]
    title: Mapped[str] = mapped_column(String(200))
    minutes: Mapped[int | None]
    link_url: Mapped[str | None] = mapped_column(String(2000), nullable=True)
    recording_url: Mapped[str | None] = mapped_column(String(2000), nullable=True)
    body: Mapped[str | None] = mapped_column(sa.Text(), nullable=True)
    #: Check questions with their answers, as ``CheckQuestion`` writes them. Read only
    #: with the lesson and replaced as a whole, so they are not rows of their own.
    questions: Mapped[list[dict[str, Any]]] = mapped_column(
        sa.JSON(), default=list, server_default="[]"
    )
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"), index=True)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now)
    ended_at: Mapped[datetime | None]
    ended_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id"), nullable=True, index=True
    )

    @property
    def has_text(self) -> bool:
        return bool(self.body)

    @property
    def question_count(self) -> int:
        return len(self.questions)


class TrainingPath(Base):
    """The lessons one kind of work needs, in order, for everybody in the department
    or for chosen people. Ended, never deleted."""

    __tablename__ = "training_path"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["department_id", "organisation_id"],
            ["hr.department.id", "hr.department.organisation_id"],
            name="fk_training_path_department_org",
        ),
        sa.Index("ix_training_path_department_org", "department_id", "organisation_id"),
        sa.Index(
            "uq_training_path_active",
            "department_id",
            "name_key",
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
    name: Mapped[str] = mapped_column(String(100))
    name_key: Mapped[str] = mapped_column(String(200))
    everyone: Mapped[bool]
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"), index=True)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now)
    ended_at: Mapped[datetime | None]
    ended_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id"), nullable=True, index=True
    )


class TrainingPathLesson(Base):
    __tablename__ = "training_path_lesson"
    __table_args__ = ({"schema": "hr"},)

    path_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("hr.training_path.id"), primary_key=True
    )
    lesson_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("hr.training_lesson.id"), primary_key=True, index=True
    )
    sort_order: Mapped[int]


class TrainingPathMember(Base):
    __tablename__ = "training_path_member"
    __table_args__ = ({"schema": "hr"},)

    path_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("hr.training_path.id"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id"), primary_key=True, index=True
    )


class TrainingLevelEntry(Base):
    """One time somebody was taught a lesson, and how far they came.

    Never edited: the newest entry that is not withdrawn counts, so a level can also
    go down.
    """

    __tablename__ = "training_level_entry"
    __table_args__ = (
        sa.CheckConstraint(
            "level IN ('seen', 'with_help', 'alone', 'can_teach')",
            name="ck_training_level_entry_level",
        ),
        sa.CheckConstraint(
            "user_id <> recorded_by AND user_id <> trained_by",
            name="ck_training_level_entry_not_own",
        ),
        sa.CheckConstraint(
            "num_nonnulls(withdrawn_at, withdrawn_by, withdraw_reason) IN (0, 3)",
            name="ck_training_level_entry_withdrawn",
        ),
        sa.Index("ix_training_level_entry_lesson_user", "lesson_id", "user_id"),
        sa.UniqueConstraint(
            "recorded_by", "submission_id", name="uq_training_level_submission"
        ),
        {"schema": "hr"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("hr.organisation.id"), index=True
    )
    lesson_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("hr.training_lesson.id"))
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"), index=True)
    level: Mapped[str] = mapped_column(String(20))
    taught_on: Mapped[date]
    trained_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"), index=True)
    recorded_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"), index=True)
    submission_id: Mapped[uuid.UUID]
    recorded_at: Mapped[datetime] = mapped_column(default=utc_now)
    withdrawn_at: Mapped[datetime | None]
    withdrawn_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id"), nullable=True, index=True
    )
    withdraw_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)


class TrainingCheckResult(Base):
    """One time somebody answered the check questions of a lesson.

    Only how many were right, never which: a trainer decides on the level.
    """

    __tablename__ = "training_check_result"
    __table_args__ = (
        sa.CheckConstraint(
            "total > 0 AND correct BETWEEN 0 AND total",
            name="ck_training_check_result_correct",
        ),
        sa.Index("ix_training_check_result_lesson_user", "lesson_id", "user_id"),
        {"schema": "hr"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("hr.organisation.id"), index=True
    )
    lesson_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("hr.training_lesson.id"))
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"), index=True)
    correct: Mapped[int]
    total: Mapped[int]
    #: ``checks.marked_version`` of what was answered; never leaves the API.
    questions_version: Mapped[str] = mapped_column(String(64))
    taken_at: Mapped[datetime] = mapped_column(default=utc_now)
