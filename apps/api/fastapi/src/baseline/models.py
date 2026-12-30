import uuid
from datetime import datetime

from sqlalchemy import JSON, CheckConstraint, ForeignKey, Index, String, text
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now


class ApprovalPolicy(Base):
    __tablename__ = "approval_policy"

    key: Mapped[str] = mapped_column(String(150), primary_key=True)
    allow_self_approval: Mapped[bool] = mapped_column(default=False)
    require_distinct_approvers: Mapped[bool] = mapped_column(default=True)


class ProductAccessPolicy(Base):
    __tablename__ = "product_access_policy"

    kind: Mapped[str] = mapped_column(String(50), primary_key=True)
    grade_ids: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)


class GradeRoleTemplate(Base):
    """One role that a job (a department's grade) suggests (ADR-0055).

    A line only suggests: access starts when a superuser confirms it. A line is
    retired and replaced, never edited, so ``user_role_assignment.grade_template_id``
    keeps naming the line a grant came from. Exactly one is set: ``role_id`` (a staff
    role), ``membership_role_key`` (a role of ``org.membership_grant``), or
    ``includes_grade_id``: everything another job of the department suggests, read each
    time, so that a change at one level carries upwards.
    """

    __tablename__ = "grade_role_template"
    __table_args__ = (
        CheckConstraint(
            "num_nonnulls(role_id, membership_role_key, includes_grade_id) = 1",
            name="one_role",
        ),
        Index(
            "uq_grade_role_template_role",
            "grade_id",
            "role_id",
            unique=True,
            postgresql_where=text("retired_at IS NULL"),
        ),
        Index(
            "uq_grade_role_template_membership_role",
            "grade_id",
            "membership_role_key",
            unique=True,
            postgresql_where=text("retired_at IS NULL"),
        ),
        Index(
            "uq_grade_role_template_includes",
            "grade_id",
            "includes_grade_id",
            unique=True,
            postgresql_where=text("retired_at IS NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    grade_id: Mapped[str] = mapped_column(
        ForeignKey("hr.grade.id", ondelete="CASCADE"), index=True
    )
    role_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("role.id", ondelete="CASCADE"), index=True
    )
    membership_role_key: Mapped[str | None] = mapped_column(String(60))
    includes_grade_id: Mapped[str | None] = mapped_column(
        ForeignKey("hr.grade.id", ondelete="CASCADE"), index=True
    )
    #: Shown apart and never ticked in advance, besides the roles whose keys already
    #: carry a risk level. For a role that the catalogue calls ordinary but that this
    #: organisation wants to decide on for each person.
    ask_first: Mapped[bool] = mapped_column(default=False)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    retired_at: Mapped[datetime | None]
