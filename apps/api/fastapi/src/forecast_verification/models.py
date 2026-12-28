"""One scored day per station (main database, ``forecast_verification`` schema).

Rows are upserted on ``(station_id, day)``: the nightly job rescores recent days,
so a late approval fills in an observation. Kept indefinitely: the baseline for
GMS improvement reporting.
"""

from datetime import date, datetime
from decimal import Decimal
from enum import Enum
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy import String
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base

SCHEMA = "forecast_verification"


class RainOutcome(str, Enum):
    """The rain yes/no result of a day (a 2x2 contingency cell)."""

    HIT = "hit"
    MISS = "miss"
    FALSE_ALARM = "false_alarm"
    CORRECT_NEGATIVE = "correct_negative"


def _values(enum: type[Enum]) -> str:
    return ", ".join(f"'{member.value}'" for member in enum)


class ScoreColumns:
    """Columns common to both methods."""

    station_id: Mapped[str] = mapped_column(String(20), primary_key=True)
    day: Mapped[date] = mapped_column(primary_key=True)
    # The forecast revision matched: the one in force before the day began.
    forecast_product_id: Mapped[UUID] = mapped_column(sa.Uuid())
    forecast_revision: Mapped[int]
    forecast_published_at: Mapped[datetime] = mapped_column(sa.DateTime())
    forecast_max_c: Mapped[Decimal | None] = mapped_column(sa.Numeric(4, 1))
    forecast_min_c: Mapped[Decimal | None] = mapped_column(sa.Numeric(4, 1))
    forecast_rain: Mapped[bool | None]
    observed_max_c: Mapped[Decimal | None] = mapped_column(sa.Numeric(4, 1))
    observed_min_c: Mapped[Decimal | None] = mapped_column(sa.Numeric(4, 1))
    observed_rain_mm: Mapped[Decimal | None] = mapped_column(sa.Numeric(6, 1))
    max_abs_error_c: Mapped[Decimal | None] = mapped_column(sa.Numeric(4, 1))
    min_abs_error_c: Mapped[Decimal | None] = mapped_column(sa.Numeric(4, 1))
    rain_outcome: Mapped[str | None] = mapped_column(String(20))
    scored_at: Mapped[datetime] = mapped_column(sa.DateTime())


class LegacyDailyScore(ScoreColumns, Base):
    """Method 1 scores, still owned by the old worker."""

    __tablename__ = "daily_score"
    __table_args__ = (
        sa.CheckConstraint(
            f"rain_outcome IS NULL OR rain_outcome IN ({_values(RainOutcome)})",
            name="rain_outcome",
        ),
        {"schema": SCHEMA},
    )


class DailyScore(ScoreColumns, Base):
    __tablename__ = "daily_score_v2"
    __table_args__ = (
        sa.CheckConstraint(
            f"rain_outcome IS NULL OR rain_outcome IN ({_values(RainOutcome)})",
            name="rain_outcome",
        ),
        {"schema": SCHEMA},
    )

    # The night before the day (the block Tonight as of 18:00). ``observed_min_c``
    # is the lowest of the day's own 24 hours, 07:00 to 07:00.
    forecast_tonight_min_c: Mapped[Decimal | None] = mapped_column(sa.Numeric(4, 1))
    observed_tonight_min_c: Mapped[Decimal | None] = mapped_column(sa.Numeric(4, 1))
    # Wind as forecast and as observed (knots, degrees it comes from).
    forecast_wind_from_deg: Mapped[int | None] = mapped_column(sa.SmallInteger)
    forecast_wind_to_deg: Mapped[int | None] = mapped_column(sa.SmallInteger)
    forecast_wind_min_kt: Mapped[Decimal | None] = mapped_column(sa.Numeric(5, 1))
    forecast_wind_max_kt: Mapped[Decimal | None] = mapped_column(sa.Numeric(5, 1))
    forecast_gust_kt: Mapped[Decimal | None] = mapped_column(sa.Numeric(5, 1))
    observed_wind_max_kt: Mapped[Decimal | None] = mapped_column(sa.Numeric(5, 1))
    observed_wind_mean_kt: Mapped[Decimal | None] = mapped_column(sa.Numeric(5, 1))
    observed_wind_dir_deg: Mapped[int | None] = mapped_column(sa.SmallInteger)
    observed_wind_hours: Mapped[int | None] = mapped_column(sa.SmallInteger)
    wind_window_complete: Mapped[bool]
    observed_gust_kt: Mapped[Decimal | None] = mapped_column(sa.Numeric(5, 1))
    # Persistence: what was last observed when the forecast was made.
    persistence_max_c: Mapped[Decimal | None] = mapped_column(sa.Numeric(4, 1))
    persistence_min_c: Mapped[Decimal | None] = mapped_column(sa.Numeric(4, 1))
    persistence_tonight_min_c: Mapped[Decimal | None] = mapped_column(sa.Numeric(4, 1))
    persistence_rain: Mapped[bool | None]
    persistence_wind_max_kt: Mapped[Decimal | None] = mapped_column(sa.Numeric(5, 1))
    #: The rules the row was scored with (``scoring.METHOD``).
    method: Mapped[int] = mapped_column(sa.SmallInteger)


class ReferenceForecast(Base):
    """A reference model's forecast for one day, as issued on ``issued_on``.

    One row per source, station, target day and issue day, so a later fetch never
    rewrites what the model said the day before. Verification reads the row issued
    the Grenada day before its target, the same lead as the published forecast."""

    __tablename__ = "reference_forecast"
    __table_args__ = {"schema": SCHEMA}

    source: Mapped[str] = mapped_column(String(30), primary_key=True)
    station_id: Mapped[str] = mapped_column(String(20), primary_key=True)
    day: Mapped[date] = mapped_column(primary_key=True)
    issued_on: Mapped[date] = mapped_column(primary_key=True)
    max_c: Mapped[Decimal | None] = mapped_column(sa.Numeric(4, 1))
    min_c: Mapped[Decimal | None] = mapped_column(sa.Numeric(4, 1))
    precipitation_mm: Mapped[Decimal | None] = mapped_column(sa.Numeric(6, 1))
    fetched_at: Mapped[datetime] = mapped_column(sa.DateTime())


class ReferenceFetch(Base):
    """When a reference feed last succeeded (a quiet window still reads as fresh)."""

    __tablename__ = "reference_fetch"
    __table_args__ = {"schema": SCHEMA}

    feed: Mapped[str] = mapped_column(String(30), primary_key=True)
    fetched_at: Mapped[datetime] = mapped_column(sa.DateTime())
