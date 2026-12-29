"""Main database. Dates are local, timestamps are naive UTC."""

import uuid
from datetime import date, datetime
from enum import Enum

import sqlalchemy as sa
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now


class PassStatus(str, Enum):
    SUBMITTED = "submitted"
    CHANGES_REQUESTED = "changes_requested"
    APPROVED = "approved"
    REFUSED = "refused"
    ISSUED = "issued"
    EXPIRED = "expired"
    LOST = "lost"
    REVOKED = "revoked"
    RETURNED = "returned"
    REPLACED = "replaced"


class PassAction(str, Enum):
    NEW = "new"
    RENEWAL = "renewal"
    REPLACEMENT = "replacement"
    CHANGE_DETAILS = "change_details"
    OTHER = "other"


class PassInvalidReason(str, Enum):
    """All the desk learns about a pass that is not valid."""

    LOST = "lost"
    REVOKED = "revoked"
    ENDED = "ended"
    RETURNED = "returned"
    REPLACED = "replaced"
    LEFT = "left"


#: The longest period of a pass on a level nobody has changed.
DEFAULT_MAX_MONTHS = 24


class PassLevel(Base):
    """Organisation additions and overrides of the five defaults."""

    __tablename__ = "level"
    __table_args__ = (
        sa.UniqueConstraint("organisation_id", "code"),
        {"schema": "passes"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(
        sa.String(100), sa.ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    code: Mapped[str] = mapped_column(sa.String(40))
    label: Mapped[str] = mapped_column(sa.String(100))
    enabled: Mapped[bool]
    max_months: Mapped[int] = mapped_column(default=DEFAULT_MAX_MONTHS)


class PassConditions(Base):
    """What a pass holder agrees to. A new text is a new version; none is changed."""

    __tablename__ = "conditions"
    __table_args__ = (
        sa.UniqueConstraint("organisation_id", "version"),
        {"schema": "passes"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(
        sa.String(100), sa.ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    version: Mapped[int]
    text: Mapped[str] = mapped_column(sa.Text)
    published_at: Mapped[datetime] = mapped_column(default=utc_now)


class AccessPass(Base):
    __tablename__ = "access_pass"
    __table_args__ = (
        sa.UniqueConstraint("organisation_id", "number"),
        sa.Index("ix_passes_holder", "applicant_id", "organisation_id"),
        sa.Index("ix_passes_queue", "organisation_id", "status", "created_at"),
        sa.Index("ix_passes_expiry", "status", "valid_to"),
        sa.Index("ix_passes_previous", "previous_id"),
        sa.Index(
            "uq_passes_uncancelled_successor",
            "previous_id",
            unique=True,
            postgresql_where=sa.text(
                "issued_at IS NOT NULL AND cancelled_before_use_at IS NULL"
            ),
        ),
        sa.CheckConstraint("valid_from <= valid_to", name="date_order"),
        sa.CheckConstraint(
            f"status IN ({', '.join(repr(s.value) for s in PassStatus)})",
            name="status",
        ),
        {"schema": "passes"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(
        sa.String(100), sa.ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    applicant_id: Mapped[uuid.UUID | None]
    applicant_name: Mapped[str | None] = mapped_column(sa.String(160))
    company: Mapped[str | None] = mapped_column(sa.String(160))
    phone: Mapped[str | None] = mapped_column(sa.String(30))
    action: Mapped[str] = mapped_column(sa.String(24))
    note: Mapped[str | None] = mapped_column(sa.String(500))
    previous_id: Mapped[uuid.UUID | None] = mapped_column(
        sa.ForeignKey("passes.access_pass.id")
    )
    level_code: Mapped[str] = mapped_column(sa.String(40))
    level: Mapped[str] = mapped_column(sa.String(100))
    conditions_version: Mapped[str | None] = mapped_column(sa.String(80))
    agreed_at: Mapped[datetime]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    status: Mapped[str] = mapped_column(
        sa.String(24), default=PassStatus.SUBMITTED.value
    )
    #: Counts moves and revocations that invalidate a pending review.
    version: Mapped[int] = mapped_column(default=1)
    reason: Mapped[str | None] = mapped_column(sa.String(500))
    number: Mapped[str | None] = mapped_column(sa.String(40))
    valid_from: Mapped[date | None]
    #: The last day, set by the approver.
    valid_to: Mapped[date | None]
    #: The previous card's last day before this handover.
    previous_valid_to: Mapped[date | None]
    second_allowed: Mapped[bool] = mapped_column(default=False)
    issued_by: Mapped[uuid.UUID | None]
    issued_at: Mapped[datetime | None]
    cancelled_before_use_at: Mapped[datetime | None]
    #: When a revoked card came back. The pass stays revoked, so that this stays known.
    collected_at: Mapped[datetime | None]
    reminded_30: Mapped[bool] = mapped_column(default=False)
    reminded_7: Mapped[bool] = mapped_column(default=False)


class VisitorPass(Base):
    __tablename__ = "visitor_pass"
    __table_args__ = (
        sa.Index("ix_passes_overdue", "organisation_id", "returned_at", "valid_until"),
        {"schema": "passes"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(
        sa.String(100), sa.ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    visitor: Mapped[str] = mapped_column(sa.String(160))
    company: Mapped[str] = mapped_column(sa.String(160))
    host: Mapped[str] = mapped_column(sa.String(160))
    escort: Mapped[str] = mapped_column(sa.String(160))
    issued_at: Mapped[datetime]
    valid_until: Mapped[datetime]
    returned_at: Mapped[datetime | None]
