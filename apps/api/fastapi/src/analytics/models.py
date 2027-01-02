"""Daily counts (ADR-0075 decision 3, main database, ``analytics`` schema).

One row per day, app, event, one dimension, organisation and source. Counts only:
no device id, user reference, account id, IP address or visitor hash. Dimension
values come from a reviewed property list. Rows are upserted on that key, so a
rerun of the rollup is safe. Kept indefinitely (ADR-0075 decision 3).
"""

import uuid
from datetime import date, datetime
from enum import Enum

import sqlalchemy as sa
from sqlalchemy import ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now

SCHEMA = "analytics"


class CountSourceKind(str, Enum):
    """Where a count came from (ADR-0075 decision 3)."""

    SERVER = "server"
    POSTHOG = "posthog"
    INGEST = "ingest"


def _values(enum: type[Enum]) -> str:
    return ", ".join(f"'{member.value}'" for member in enum)


class AccountErasure(Base):
    """A deleted account whose PostHog record is still to be erased.

    Holds the anonymised account's id and nothing else; the row goes once
    PostHog accepts the request (``erasure.py``).
    """

    __tablename__ = "account_erasure"
    __table_args__ = {"schema": SCHEMA}

    user_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    requested_at: Mapped[datetime]


class DailyCount(Base):
    __tablename__ = "daily_count"
    __table_args__ = (
        sa.CheckConstraint("count >= 0", name="count"),
        sa.CheckConstraint(f"source IN ({_values(CountSourceKind)})", name="source"),
        sa.Index("ix_daily_count_org_day", "organisation_id", "day"),
        {"schema": SCHEMA},
    )

    day: Mapped[date] = mapped_column(primary_key=True)
    app: Mapped[str] = mapped_column(String(60), primary_key=True)
    event: Mapped[str] = mapped_column(String(80), primary_key=True)
    #: ``""`` when the count has no dimension.
    dimension_name: Mapped[str] = mapped_column(
        String(60), primary_key=True, default="", server_default=""
    )
    dimension_value: Mapped[str] = mapped_column(
        String(120), primary_key=True, default="", server_default=""
    )
    organisation_id: Mapped[str] = mapped_column(
        ForeignKey("org.organisation.id", ondelete="CASCADE"), primary_key=True
    )
    source: Mapped[str] = mapped_column(String(20), primary_key=True)
    count: Mapped[int] = mapped_column(sa.BigInteger)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)
