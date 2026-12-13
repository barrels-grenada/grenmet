import uuid
from datetime import datetime
from typing import Any

import sqlalchemy as sa
from sqlalchemy import JSON, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now


class AuditEntry(Base):
    """One create/update/delete of a tracked row.

    ``entity_type``/``entity_id`` is the subject the history is read under (e.g.
    every profile, address and employment change groups under ``employee`` +
    user id); ``record_type``/``record_id`` is the concrete row that changed.
    Values of sensitive fields are stored and masked on read, never dropped.
    """

    __tablename__ = "audit_entry"
    __table_args__ = (
        sa.Index("ix_audit_entry_entity", "entity_type", "entity_id", "created_at"),
        # Global log, newest first with a keyset on (created_at, id): without it
        # every page sorts the whole append-only table.
        sa.Index("ix_audit_entry_created_id", "created_at", "id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    entity_type: Mapped[str] = mapped_column(String(60))
    entity_id: Mapped[str] = mapped_column(String(100))
    record_type: Mapped[str] = mapped_column(String(60))
    record_id: Mapped[str] = mapped_column(String(100))
    organisation_id: Mapped[str | None] = mapped_column(String(100), nullable=True)
    action: Mapped[str] = mapped_column(String(20))
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # How the actor signed in: "account" or "app" (ADR-0016). NULL on rows written
    # before this column existed, by system jobs, or outside an organisation request.
    actor_session: Mapped[str | None] = mapped_column(String(10), nullable=True)
    # The app whose session made the change; set only when ``actor_session`` is "app".
    actor_app: Mapped[str | None] = mapped_column(String(40), nullable=True)
    changes: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class SetupAudit(Base):
    """One administrator change to staff, access or HR setup (who, whom, what).

    Read-only since #3243: new setup changes go to ``audit_entry`` (entity
    ``setup``) through ``audit.service.stage_setup_entry``. Existing rows stay
    here until a reader needs them and the owner approves retiring the table. The
    table keeps its first name, ``baseline_audit`` (#2873).
    """

    __tablename__ = "baseline_audit"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    actor_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"))
    subject_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id"), nullable=True
    )
    action: Mapped[str] = mapped_column(String(100))
    details: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
