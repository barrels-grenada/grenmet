"""A closed account that its owner can still bring back (#5140)."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, CheckConstraint, ForeignKey, Index, String, text
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now


class AccountClosure(Base):
    """One closing of an account by its owner, from the request to its end.

    Open (``ended_at`` empty) means: closed, signed out, and still restorable until
    ``wipe_at``. It ends ``restored`` or ``wiped``. At most one open row per account.
    Ids and times only; the row stays as history and holds nothing about the person.
    """

    __tablename__ = "account_closure"
    __table_args__ = (
        CheckConstraint(
            "(ended_at IS NULL AND outcome IS NULL) OR "
            "(ended_at IS NOT NULL AND outcome IN ('restored', 'wiped'))",
            name="ended",
        ),
        Index(
            "uq_account_closure_open",
            "user_id",
            unique=True,
            postgresql_where=text("ended_at IS NULL"),
        ),
        Index("ix_account_closure_user_id", "user_id"),
        Index(
            "ix_account_closure_due",
            "wipe_at",
            postgresql_where=text("ended_at IS NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"))
    closed_at: Mapped[datetime] = mapped_column(default=utc_now)
    #: Fixed at the closing: a later change of the setting moves no promised date.
    wipe_at: Mapped[datetime]
    #: What the person chose on the delete page; carried out at the wipe.
    erase_business_contacts: Mapped[bool] = mapped_column(default=False)
    reminder_sent_at: Mapped[datetime | None]
    ended_at: Mapped[datetime | None]
    outcome: Mapped[str | None] = mapped_column(String(20))
    #: What each product switched off, by domain name, so a restore can switch the
    #: same things on again (``Domain.account_closure``).
    paused: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
