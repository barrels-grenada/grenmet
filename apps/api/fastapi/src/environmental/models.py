"""Latest fetched series per kind and point (main database, ``environment`` schema).

One row per (kind, point): each successful fetch replaces the row, so the table
stays tiny and a failed fetch leaves the previous series in place.
"""

import uuid
from datetime import date, datetime
from typing import Any

import sqlalchemy as sa
from sqlalchemy import String
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now


class EnvironmentSeries(Base):
    __tablename__ = "series"
    __table_args__ = (
        sa.UniqueConstraint("kind", "point_id", name="uq_environment_series_point"),
        sa.CheckConstraint("kind IN ('marine', 'air')", name="kind"),
        {"schema": "environment"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    kind: Mapped[str] = mapped_column(String(20))
    point_id: Mapped[str] = mapped_column(String(60))
    # Provider run / forecast issue time and the time we fetched it (naive UTC).
    issued_at: Mapped[datetime]
    fetched_at: Mapped[datetime] = mapped_column(default=utc_now)
    # Dataset ids the values came from, comma separated.
    products: Mapped[str] = mapped_column(String(300))
    # Compact list of {time, <variable>: value} rows, oldest first.
    rows: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)


class Earthquake(Base):
    """One USGS event near Grenada (#2430). Re-fetching an event overwrites it."""

    __tablename__ = "earthquake"
    __table_args__ = (
        sa.Index("ix_earthquake_occurred_at", "occurred_at"),
        {"schema": "environment"},
    )

    event_id: Mapped[str] = mapped_column(String(60), primary_key=True)
    occurred_at: Mapped[datetime]
    magnitude: Mapped[float]
    magnitude_type: Mapped[str | None] = mapped_column(String(20))
    place: Mapped[str | None] = mapped_column(String(300))
    latitude: Mapped[float]
    longitude: Mapped[float]
    depth_km: Mapped[float | None]
    distance_km: Mapped[float]
    url: Mapped[str | None] = mapped_column(String(500))
    tsunami: Mapped[bool] = mapped_column(default=False)
    fetched_at: Mapped[datetime] = mapped_column(default=utc_now)


class QuakeFetch(Base):
    """When the USGS fetch last succeeded (#2430), even when it found no events."""

    __tablename__ = "quake_fetch"
    __table_args__ = {"schema": "environment"}

    feed: Mapped[str] = mapped_column(String(30), primary_key=True)
    fetched_at: Mapped[datetime]


class NaturalEvent(Base):
    """One NASA EONET event near Grenada (#2430). Re-fetching an event overwrites it."""

    __tablename__ = "natural_event"
    __table_args__ = (
        sa.Index("ix_natural_event_event_date", "event_date"),
        {"schema": "environment"},
    )

    event_id: Mapped[str] = mapped_column(String(40), primary_key=True)
    title: Mapped[str] = mapped_column(String(300))
    category_id: Mapped[str] = mapped_column(String(40))
    category_title: Mapped[str] = mapped_column(String(80))
    event_date: Mapped[datetime]
    latitude: Mapped[float]
    longitude: Mapped[float]
    distance_km: Mapped[float]
    closed_at: Mapped[datetime | None]
    magnitude_value: Mapped[float | None]
    magnitude_unit: Mapped[str | None] = mapped_column(String(30))
    source_id: Mapped[str | None] = mapped_column(String(40))
    url: Mapped[str | None] = mapped_column(String(500))
    fetched_at: Mapped[datetime] = mapped_column(default=utc_now)


class EonetFetch(Base):
    """When the EONET fetch last succeeded (#2430), even when it found no events."""

    __tablename__ = "eonet_fetch"
    __table_args__ = {"schema": "environment"}

    feed: Mapped[str] = mapped_column(String(30), primary_key=True)
    fetched_at: Mapped[datetime]


class SpaceWeatherScale(Base):
    """The current NOAA SWPC scales (#2430): one row, replaced on each fetch."""

    __tablename__ = "space_weather_scale"
    __table_args__ = {"schema": "environment"}

    scope: Mapped[str] = mapped_column(String(20), primary_key=True)
    observed_at: Mapped[datetime | None]
    geomagnetic: Mapped[int | None]
    geomagnetic_text: Mapped[str | None] = mapped_column(String(40))
    solar_radiation: Mapped[int | None]
    solar_radiation_text: Mapped[str | None] = mapped_column(String(40))
    radio_blackout: Mapped[int | None]
    radio_blackout_text: Mapped[str | None] = mapped_column(String(40))
    fetched_at: Mapped[datetime] = mapped_column(default=utc_now)


class SpaceWeatherAlert(Base):
    """One NOAA SWPC alert, watch or warning (#2430). Re-fetching overwrites it."""

    __tablename__ = "space_weather_alert"
    __table_args__ = (
        sa.Index("ix_space_weather_alert_issued_at", "issued_at"),
        {"schema": "environment"},
    )

    alert_id: Mapped[str] = mapped_column(String(80), primary_key=True)
    product_id: Mapped[str] = mapped_column(String(20))
    issued_at: Mapped[datetime]
    headline: Mapped[str | None] = mapped_column(String(200))
    message: Mapped[str] = mapped_column(String(2000))
    fetched_at: Mapped[datetime] = mapped_column(default=utc_now)


class SpaceWeatherFetch(Base):
    """When the SWPC fetch last succeeded (#2430), even when no alert is active."""

    __tablename__ = "space_weather_fetch"
    __table_args__ = {"schema": "environment"}

    feed: Mapped[str] = mapped_column(String(30), primary_key=True)
    fetched_at: Mapped[datetime]


class ClimateDaily(Base):
    """One NASA POWER day per point (#2425). Re-fetching a day overwrites it."""

    __tablename__ = "climate_daily"
    __table_args__ = {"schema": "environment"}

    point_id: Mapped[str] = mapped_column(String(60), primary_key=True)
    day: Mapped[date] = mapped_column(primary_key=True)
    # mm/day (PRECTOTCORR) and kWh/m2/day (ALLSKY_SFC_SW_DWN); None when missing.
    precipitation_mm: Mapped[float | None]
    solar_kwh_m2: Mapped[float | None]
    fetched_at: Mapped[datetime] = mapped_column(default=utc_now)
