"""Ops picture table (main database, ``opspicture`` schema). Datetimes are naive UTC."""

import uuid
from datetime import datetime

from sqlalchemy import Index, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now

SCHEMA = "opspicture"


class PictureItem(Base):
    """One item of one section of one organisation's picture.

    ``(organisation_id, section, source_id)`` is unique, so a handler that runs
    twice on one event writes one row. ``active`` goes false when the source
    ends the item (a cancelled warning), and the row stays until pruned: an end
    event that arrives before its start keeps the item ended.
    """

    __tablename__ = "item"
    __table_args__ = (
        UniqueConstraint(
            "organisation_id", "section", "source_id", name="item_source_key"
        ),
        Index("item_read_idx", "organisation_id", "active", "section"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    #: A plain id: the organisation lives in another schema and may be erased there.
    organisation_id: Mapped[str] = mapped_column(String(100))
    section: Mapped[str] = mapped_column(String(40))
    source_id: Mapped[str] = mapped_column(String(100))
    title: Mapped[str] = mapped_column(String(200))
    severity: Mapped[str] = mapped_column(String(20))
    occurred_at: Mapped[datetime]
    valid_until: Mapped[datetime | None]
    active: Mapped[bool] = mapped_column(default=True)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)
