"""Car parks and how full each one was (main database, ``carpark`` schema).

A composite foreign key keeps each record in its car park's organisation.
"""

import uuid
from datetime import datetime
from enum import Enum

import sqlalchemy as sa
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now


class CarparkFullness(str, Enum):
    SPACES = "spaces"
    NEARLY_FULL = "nearly_full"
    FULL = "full"
    CLOSED = "closed"


class CarPark(Base):
    __tablename__ = "car_park"
    __table_args__ = (
        sa.UniqueConstraint("organisation_id", "id", name="car_park_org_id"),
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        sa.CheckConstraint("space_count > 0", name="space_count"),
        sa.Index(
            "car_park_org_name",
            "organisation_id",
            sa.text("lower(name)"),
            unique=True,
        ),
        {"schema": "carpark"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(sa.String(100))
    name: Mapped[str] = mapped_column(sa.String(80))
    place: Mapped[str] = mapped_column(sa.String(200))
    space_count: Mapped[int | None]
    in_use: Mapped[bool]
    #: Shown on the organisation's public site. Never true by default.
    is_public: Mapped[bool]
    #: Records up to this id were made under another name or place, or before the car
    #: park was last taken out of use or put back. They say nothing about it as it is.
    outdated_up_to_id: Mapped[int | None] = mapped_column(sa.BigInteger)
    revision: Mapped[int] = mapped_column(default=1)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class FullnessRecord(Base):
    """One look at one car park. Append only: a correction is a new record."""

    __tablename__ = "fullness_record"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["organisation_id", "car_park_id"],
            ["carpark.car_park.organisation_id", "carpark.car_park.id"],
            name="fullness_record_car_park_fk",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "level IN ('spaces','nearly_full','full','closed')", name="level"
        ),
        sa.Index("fullness_record_latest", "organisation_id", "car_park_id", "id"),
        {"schema": "carpark"},
    )

    #: Counts up, so the last record is certain even within one clock tick.
    id: Mapped[int] = mapped_column(sa.BigInteger, sa.Identity(), primary_key=True)
    organisation_id: Mapped[str] = mapped_column(sa.String(100))
    car_park_id: Mapped[uuid.UUID]
    level: Mapped[str] = mapped_column(sa.String(12))
    recorded_at: Mapped[datetime] = mapped_column(default=utc_now)
    recorded_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        sa.ForeignKey("user.id", ondelete="SET NULL"), index=True
    )
