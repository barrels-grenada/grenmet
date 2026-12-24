from __future__ import annotations

import asyncio
import logging
from datetime import UTC, date, datetime, timedelta
from typing import Any

import httpx
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from src import provider_health
from src.db_io import end_transaction
from src.utils.datetime import utc_now

from . import (
    eonet_events,
    nasa_power,
    parsing,
    providers,
    swpc_space_weather,
    usgs_quakes,
)
from .config import EnvironmentalConfig, environmental_settings
from .models import (
    ClimateDaily,
    Earthquake,
    EnvironmentSeries,
    EonetFetch,
    NaturalEvent,
    QuakeFetch,
    SpaceWeatherFetch,
)
from .models import (
    SpaceWeatherAlert as SpaceWeatherAlertRow,
)
from .models import (
    SpaceWeatherScale as SpaceWeatherScaleRow,
)
from .points import (
    ATTRIBUTION_AIR,
    ATTRIBUTION_CLIMATE,
    ATTRIBUTION_EONET,
    ATTRIBUTION_MARINE,
    ATTRIBUTION_QUAKES,
    ATTRIBUTION_SWPC,
    POINTS,
    Point,
)
from .schemas import (
    AirResponse,
    AirRow,
    ClimateDailyResponse,
    ClimateDay,
    EarthquakeEvent,
    EarthquakesResponse,
    MarineResponse,
    MarineRow,
    NaturalEventItem,
    NaturalEventsResponse,
    Provenance,
    SpaceWeatherAlert,
    SpaceWeatherResponse,
    SpaceWeatherScaleLevel,
)

logger = logging.getLogger(__name__)

MARINE_SOURCE = "Copernicus Marine Service (Global Ocean analysis and forecast)"
EONET_FEED = "nasa_eonet"
EONET_SOURCE = "NASA EONET (Earth Observatory Natural Event Tracker, v3 events)"
QUAKES_FEED = "usgs_quakes"
QUAKES_SOURCE = "USGS Earthquake Hazards Program (FDSN event service, GeoJSON)"
SWPC_FEED = "noaa_swpc"
SWPC_SOURCE = "NOAA Space Weather Prediction Center (products service, JSON)"
# Alerts older than this are deleted on each successful fetch.
SWPC_ALERT_KEEP = timedelta(days=7)
CLIMATE_SOURCE = "NASA POWER (daily point data, community RE)"
AIR_SOURCE = "Copernicus Atmosphere Monitoring Service (CAMS global forecast)"
# Marine series start a few hours back so the current sea state is included.
MARINE_LOOKBACK = timedelta(hours=6)


def _aware(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value


def _nearest(rows: list[Any], now: datetime) -> Any | None:
    if not rows:
        return None
    return min(rows, key=lambda r: abs((_aware(r.time) - now).total_seconds()))


async def _load(
    session: AsyncSession, kind: str, point_id: str
) -> EnvironmentSeries | None:
    result = await session.execute(
        select(EnvironmentSeries).where(
            EnvironmentSeries.kind == kind, EnvironmentSeries.point_id == point_id
        )
    )
    return result.scalar_one_or_none()


def _provenance(row: EnvironmentSeries, source: str) -> Provenance:
    return Provenance(
        source=source,
        issued_at=_aware(row.issued_at),
        fetched_at=_aware(row.fetched_at),
    )


def _is_stale(
    row: EnvironmentSeries, config: EnvironmentalConfig, now: datetime
) -> bool:
    age = now - _aware(row.fetched_at)
    return age > timedelta(hours=config.ENVIRONMENT_STALE_AFTER_HOURS)


async def get_marine(
    session: AsyncSession,
    point: Point,
    *,
    config: EnvironmentalConfig = environmental_settings,
    now: datetime | None = None,
) -> MarineResponse:
    now = now or datetime.now(UTC)
    base: dict[str, Any] = {
        "point": point.id,
        "point_name": point.name,
        "lat": point.lat,
        "lon": point.lon,
        "attribution": ATTRIBUTION_MARINE,
    }
    if not config.marine_enabled:
        return MarineResponse(available=False, **base)
    stored = await _load(session, "marine", point.id)
    if stored is None or not stored.rows:
        return MarineResponse(available=False, **base)
    series = [MarineRow.model_validate(r) for r in stored.rows]
    return MarineResponse(
        available=True,
        provenance=_provenance(stored, MARINE_SOURCE),
        stale=_is_stale(stored, config, now),
        latest=_nearest(series, now),
        series=series,
        **base,
    )


async def get_air(
    session: AsyncSession,
    point: Point,
    *,
    config: EnvironmentalConfig = environmental_settings,
    now: datetime | None = None,
) -> AirResponse:
    now = now or datetime.now(UTC)
    base: dict[str, Any] = {
        "point": point.id,
        "point_name": point.name,
        "lat": point.lat,
        "lon": point.lon,
        "attribution": ATTRIBUTION_AIR,
    }
    if not config.air_enabled:
        return AirResponse(available=False, **base)
    stored = await _load(session, "air", point.id)
    if stored is None or not stored.rows:
        return AirResponse(available=False, **base)
    series = [AirRow.model_validate(r) for r in stored.rows]
    return AirResponse(
        available=True,
        provenance=_provenance(stored, AIR_SOURCE),
        stale=_is_stale(stored, config, now),
        latest=_nearest(series, now),
        series=series,
        **base,
    )


async def _store(
    session: AsyncSession,
    *,
    kind: str,
    rows_by_point: dict[str, list[dict[str, Any]]],
    issued_at: datetime,
    products: str,
) -> None:
    fetched = utc_now()
    issued = _aware(issued_at).astimezone(UTC).replace(tzinfo=None)
    for point_id, rows in rows_by_point.items():
        if not rows:
            continue
        statement = insert(EnvironmentSeries).values(
            kind=kind,
            point_id=point_id,
            issued_at=issued,
            fetched_at=fetched,
            products=products,
            rows=rows,
        )
        await session.execute(
            statement.on_conflict_do_update(
                constraint="uq_environment_series_point",
                set_={
                    "issued_at": issued,
                    "fetched_at": fetched,
                    "products": products,
                    "rows": rows,
                },
            )
        )
    await session.commit()


async def refresh_marine(
    session: AsyncSession,
    *,
    config: EnvironmentalConfig = environmental_settings,
    now: datetime | None = None,
) -> int:
    """Fetch and store marine series. Returns points stored; 0 when disabled.

    A provider failure raises ProviderError and leaves the previous rows.
    """
    if not config.marine_enabled:
        return 0
    now = now or datetime.now(UTC)
    start = now - MARINE_LOOKBACK
    end = now + timedelta(hours=config.ENVIRONMENT_FORECAST_HOURS)
    # No transaction while the provider answers (#2842).
    await end_transaction(session)
    with provider_health.watch(
        "copernicus", "marine", errors=(providers.ProviderError,)
    ):
        waves, sst = await asyncio.to_thread(
            providers.fetch_marine, config, start=start, end=end
        )
    rows = parsing.parse_marine(waves, sst, POINTS, start=start, end=end)
    # The product does not expose the run time through a subset; use the newest
    # model step at or before the fetch.
    past = [
        datetime.fromisoformat(r["time"])
        for series in rows.values()
        for r in series
        if datetime.fromisoformat(r["time"]) <= now
    ]
    issued_at = max(past) if past else now
    await _store(
        session,
        kind="marine",
        rows_by_point=rows,
        issued_at=issued_at,
        products=f"{config.COPERNICUS_WAVE_DATASET_ID},{config.COPERNICUS_SST_DATASET_ID}",
    )
    return sum(1 for series in rows.values() if series)


async def refresh_air(
    session: AsyncSession,
    *,
    config: EnvironmentalConfig = environmental_settings,
    now: datetime | None = None,
) -> int:
    """Fetch and store CAMS series. Returns points stored; 0 when disabled."""
    if not config.air_enabled:
        return 0
    now = now or datetime.now(UTC)
    run = providers.latest_cams_run(now)
    # No transaction while the provider answers (#2842).
    await end_transaction(session)
    with provider_health.watch("copernicus", "cams", errors=(providers.ProviderError,)):
        ds = await asyncio.to_thread(providers.fetch_cams, config, run=run)
    rows = parsing.parse_cams(
        ds,
        POINTS,
        end=run + timedelta(hours=config.ENVIRONMENT_FORECAST_HOURS),
    )
    await _store(
        session,
        kind="air",
        rows_by_point=rows,
        issued_at=parsing.cams_issued_at(ds),
        products=config.CAMS_DATASET_ID,
    )
    return sum(1 for series in rows.values() if series)


async def get_climate_daily(
    session: AsyncSession,
    point: Point,
    *,
    days: int,
    config: EnvironmentalConfig = environmental_settings,
    now: datetime | None = None,
) -> ClimateDailyResponse:
    """The newest ``days`` stored NASA POWER days for a point, oldest first."""
    now = now or datetime.now(UTC)
    base: dict[str, Any] = {
        "point": point.id,
        "point_name": point.name,
        "lat": point.lat,
        "lon": point.lon,
        "attribution": ATTRIBUTION_CLIMATE,
    }
    if not config.NASA_POWER_ENABLED:
        return ClimateDailyResponse(available=False, **base)
    result = await session.execute(
        select(ClimateDaily)
        .where(ClimateDaily.point_id == point.id)
        .order_by(ClimateDaily.day.desc())
        .limit(days)
    )
    rows = list(result.scalars())
    if not rows:
        return ClimateDailyResponse(available=False, **base)
    fetched = max(_aware(r.fetched_at) for r in rows)
    stale = now - fetched > timedelta(hours=config.NASA_POWER_STALE_AFTER_HOURS)
    return ClimateDailyResponse(
        available=True,
        provenance=Provenance(source=CLIMATE_SOURCE, fetched_at=fetched),
        stale=stale,
        series=[
            ClimateDay(
                date=r.day,
                precipitation_mm=r.precipitation_mm,
                solar_kwh_m2=r.solar_kwh_m2,
            )
            for r in reversed(rows)
        ],
        **base,
    )


async def refresh_climate(
    session: AsyncSession,
    *,
    config: EnvironmentalConfig = environmental_settings,
    client: httpx.AsyncClient | None = None,
    today: date | None = None,
) -> int:
    """Fetch NASA POWER daily rows for every point and upsert them by (point, day).

    Returns rows stored; 0 when disabled. Any point failing raises ProviderError
    before anything is written, so the stored rows stay as they were. Re-running
    over the same days overwrites them (idempotent)."""
    if not config.NASA_POWER_ENABLED:
        return 0
    end = today or datetime.now(UTC).date()
    start = end - timedelta(days=config.NASA_POWER_LOOKBACK_DAYS)
    # No external call inside an open transaction (#2596).
    await end_transaction(session)
    owned = client is None
    http = client or nasa_power.make_client(config)
    fetched_rows: list[dict[str, Any]] = []
    try:
        with provider_health.watch(
            "nasa_power", "daily", errors=(nasa_power.ProviderError,)
        ):
            for point in POINTS:
                rows = await nasa_power.fetch_daily(
                    http, config, point, start=start, end=end
                )
                fetched_rows.extend({"point_id": point.id, **row} for row in rows)
    finally:
        if owned:
            await http.aclose()
    if not fetched_rows:
        return 0
    statement = insert(ClimateDaily).values(
        [{**row, "fetched_at": utc_now()} for row in fetched_rows]
    )
    await session.execute(
        statement.on_conflict_do_update(
            index_elements=["point_id", "day"],
            set_={
                "precipitation_mm": statement.excluded.precipitation_mm,
                "solar_kwh_m2": statement.excluded.solar_kwh_m2,
                "fetched_at": statement.excluded.fetched_at,
            },
        )
    )
    await session.commit()
    return len(fetched_rows)


async def get_earthquakes(
    session: AsyncSession,
    *,
    days: int,
    min_magnitude: float,
    limit: int,
    config: EnvironmentalConfig = environmental_settings,
    now: datetime | None = None,
) -> EarthquakesResponse:
    """Stored events of the last ``days`` days at or above a magnitude, newest first."""
    now = now or datetime.now(UTC)
    base: dict[str, Any] = {
        "radius_km": config.USGS_QUAKES_RADIUS_KM,
        "min_magnitude": max(min_magnitude, config.USGS_QUAKES_MIN_MAGNITUDE),
        "attribution": ATTRIBUTION_QUAKES,
    }
    if not config.USGS_QUAKES_ENABLED:
        return EarthquakesResponse(available=False, **base)
    state = await session.get(QuakeFetch, QUAKES_FEED)
    if state is None:
        return EarthquakesResponse(available=False, **base)
    fetched = _aware(state.fetched_at)
    stale = now - fetched > timedelta(hours=config.USGS_QUAKES_STALE_AFTER_HOURS)
    since = (now - timedelta(days=days)).replace(tzinfo=None)
    result = await session.execute(
        select(Earthquake)
        .where(
            Earthquake.occurred_at >= since,
            Earthquake.magnitude >= base["min_magnitude"],
        )
        .order_by(Earthquake.occurred_at.desc(), Earthquake.event_id)
        .limit(limit)
    )
    rows = list(result.scalars())
    return EarthquakesResponse(
        available=True,
        provenance=Provenance(source=QUAKES_SOURCE, fetched_at=fetched),
        stale=stale,
        events=[
            EarthquakeEvent(
                id=r.event_id,
                time=_aware(r.occurred_at),
                magnitude=r.magnitude,
                magnitude_type=r.magnitude_type,
                place=r.place,
                lat=r.latitude,
                lon=r.longitude,
                depth_km=r.depth_km,
                distance_km=r.distance_km,
                url=usgs_quakes.safe_url(r.url),
                tsunami=r.tsunami,
            )
            for r in rows
        ],
        **base,
    )


async def refresh_earthquakes(
    session: AsyncSession,
    *,
    config: EnvironmentalConfig = environmental_settings,
    client: httpx.AsyncClient | None = None,
    now: datetime | None = None,
) -> int:
    """Fetch recent USGS events near Grenada and upsert them by event id.

    Returns rows stored; 0 when disabled or when USGS reports no events. A failed
    request raises ProviderError before anything is written, so the stored rows
    stay as they were. Re-running over the same window overwrites revisions."""
    if not config.USGS_QUAKES_ENABLED:
        return 0
    start = (now or datetime.now(UTC)) - timedelta(
        days=config.USGS_QUAKES_LOOKBACK_DAYS
    )
    # No external call inside an open transaction (#2596).
    await end_transaction(session)
    owned = client is None
    http = client or usgs_quakes.make_client(config)
    try:
        with provider_health.watch(
            "usgs", "events", errors=(usgs_quakes.ProviderError,)
        ):
            events = await usgs_quakes.fetch_events(http, config, start=start)
    finally:
        if owned:
            await http.aclose()
    fetched_at = utc_now()
    # Record the success first so a quiet window still reads as fresh.
    marker = insert(QuakeFetch).values(feed=QUAKES_FEED, fetched_at=fetched_at)
    await session.execute(
        marker.on_conflict_do_update(
            index_elements=["feed"], set_={"fetched_at": marker.excluded.fetched_at}
        )
    )
    if not events:
        await session.commit()
        return 0
    statement = insert(Earthquake).values(
        [{**event, "fetched_at": fetched_at} for event in events]
    )
    await session.execute(
        statement.on_conflict_do_update(
            index_elements=["event_id"],
            set_={
                column: getattr(statement.excluded, column)
                for column in (*events[0], "fetched_at")
                if column != "event_id"
            },
        )
    )
    await session.commit()
    return len(events)


def _level(scale: int | None, text: str | None) -> SpaceWeatherScaleLevel | None:
    return None if scale is None else SpaceWeatherScaleLevel(scale=scale, text=text)


async def get_space_weather(
    session: AsyncSession,
    *,
    hours: int,
    limit: int,
    config: EnvironmentalConfig = environmental_settings,
    now: datetime | None = None,
) -> SpaceWeatherResponse:
    """Stored current scales and the alerts issued in the last ``hours`` hours."""
    now = now or datetime.now(UTC)
    base: dict[str, Any] = {
        "attribution": ATTRIBUTION_SWPC,
        "source_url": swpc_space_weather.SITE_URL,
    }
    if not config.SWPC_ENABLED:
        return SpaceWeatherResponse(available=False, **base)
    state = await session.get(SpaceWeatherFetch, SWPC_FEED)
    if state is None:
        return SpaceWeatherResponse(available=False, **base)
    fetched = _aware(state.fetched_at)
    stale = now - fetched > timedelta(hours=config.SWPC_STALE_AFTER_HOURS)
    scales = await session.get(SpaceWeatherScaleRow, swpc_space_weather.SCOPE)
    since = (now - timedelta(hours=hours)).replace(tzinfo=None)
    result = await session.execute(
        select(SpaceWeatherAlertRow)
        .where(SpaceWeatherAlertRow.issued_at >= since)
        .order_by(SpaceWeatherAlertRow.issued_at.desc(), SpaceWeatherAlertRow.alert_id)
        .limit(limit)
    )
    return SpaceWeatherResponse(
        available=True,
        provenance=Provenance(source=SWPC_SOURCE, fetched_at=fetched),
        stale=stale,
        observed_at=_aware(scales.observed_at)
        if scales is not None and scales.observed_at is not None
        else None,
        geomagnetic=_level(scales.geomagnetic, scales.geomagnetic_text)
        if scales
        else None,
        solar_radiation=_level(scales.solar_radiation, scales.solar_radiation_text)
        if scales
        else None,
        radio_blackout=_level(scales.radio_blackout, scales.radio_blackout_text)
        if scales
        else None,
        alerts=[
            SpaceWeatherAlert(
                id=r.alert_id,
                product_id=r.product_id,
                issued_at=_aware(r.issued_at),
                headline=r.headline,
                message=r.message,
            )
            for r in result.scalars()
        ],
        **base,
    )


async def refresh_space_weather(
    session: AsyncSession,
    *,
    config: EnvironmentalConfig = environmental_settings,
    client: httpx.AsyncClient | None = None,
    now: datetime | None = None,
) -> int:
    """Fetch the current SWPC scales and alerts and store them.

    Returns alerts stored; 0 when disabled. A failed request raises ProviderError
    before anything is written, so the stored rows stay as they were."""
    if not config.SWPC_ENABLED:
        return 0
    # No external call inside an open transaction (#2596).
    await end_transaction(session)
    owned = client is None
    http = client or swpc_space_weather.make_client(config)
    try:
        with provider_health.watch(
            "swpc", "space-weather", errors=(swpc_space_weather.ProviderError,)
        ):
            scales, alerts = await swpc_space_weather.fetch_space_weather(http, config)
    finally:
        if owned:
            await http.aclose()
    fetched_at = utc_now()
    # Record the success first so a quiet window still reads as fresh.
    marker = insert(SpaceWeatherFetch).values(feed=SWPC_FEED, fetched_at=fetched_at)
    await session.execute(
        marker.on_conflict_do_update(
            index_elements=["feed"], set_={"fetched_at": marker.excluded.fetched_at}
        )
    )
    scale_row = insert(SpaceWeatherScaleRow).values(
        {**scales, "fetched_at": fetched_at}
    )
    await session.execute(
        scale_row.on_conflict_do_update(
            index_elements=["scope"],
            set_={
                column: getattr(scale_row.excluded, column)
                for column in (*scales, "fetched_at")
                if column != "scope"
            },
        )
    )
    keep_from = ((now or datetime.now(UTC)) - SWPC_ALERT_KEEP).replace(tzinfo=None)
    await session.execute(
        delete(SpaceWeatherAlertRow).where(SpaceWeatherAlertRow.issued_at < keep_from)
    )
    alerts = [alert for alert in alerts if alert["issued_at"] >= keep_from]
    if alerts:
        statement = insert(SpaceWeatherAlertRow).values(
            [{**alert, "fetched_at": fetched_at} for alert in alerts]
        )
        await session.execute(
            statement.on_conflict_do_update(
                index_elements=["alert_id"],
                set_={
                    column: getattr(statement.excluded, column)
                    for column in (*alerts[0], "fetched_at")
                    if column != "alert_id"
                },
            )
        )
    await session.commit()
    return len(alerts)


async def get_natural_events(
    session: AsyncSession,
    *,
    days: int,
    category: str | None,
    limit: int,
    config: EnvironmentalConfig = environmental_settings,
    now: datetime | None = None,
) -> NaturalEventsResponse:
    """Stored events of the last ``days`` days, optionally one category, newest first."""
    now = now or datetime.now(UTC)
    base: dict[str, Any] = {
        "radius_km": config.EONET_RADIUS_KM,
        "attribution": ATTRIBUTION_EONET,
    }
    if not config.EONET_ENABLED:
        return NaturalEventsResponse(available=False, **base)
    state = await session.get(EonetFetch, EONET_FEED)
    if state is None:
        return NaturalEventsResponse(available=False, **base)
    fetched = _aware(state.fetched_at)
    stale = now - fetched > timedelta(hours=config.EONET_STALE_AFTER_HOURS)
    since = (now - timedelta(days=days)).replace(tzinfo=None)
    query = select(NaturalEvent).where(NaturalEvent.event_date >= since)
    if category:
        query = query.where(NaturalEvent.category_id == category)
    result = await session.execute(
        query.order_by(NaturalEvent.event_date.desc(), NaturalEvent.event_id).limit(
            limit
        )
    )
    return NaturalEventsResponse(
        available=True,
        provenance=Provenance(source=EONET_SOURCE, fetched_at=fetched),
        stale=stale,
        events=[
            NaturalEventItem(
                id=r.event_id,
                title=r.title,
                category=r.category_id,
                category_title=r.category_title,
                time=_aware(r.event_date),
                lat=r.latitude,
                lon=r.longitude,
                distance_km=r.distance_km,
                closed_at=_aware(r.closed_at) if r.closed_at else None,
                magnitude_value=r.magnitude_value,
                magnitude_unit=r.magnitude_unit,
                source_id=r.source_id,
                url=eonet_events.safe_url(r.url),
            )
            for r in result.scalars()
        ],
        **base,
    )


async def refresh_natural_events(
    session: AsyncSession,
    *,
    config: EnvironmentalConfig = environmental_settings,
    client: httpx.AsyncClient | None = None,
) -> int:
    """Fetch recent EONET events near Grenada and upsert them by event id.

    Returns rows stored; 0 when disabled or when EONET reports no events. A failed
    request raises ProviderError before anything is written, so the stored rows
    stay as they were. Re-running over the same window overwrites revisions."""
    if not config.EONET_ENABLED:
        return 0
    # No external call inside an open transaction (#2596).
    await end_transaction(session)
    owned = client is None
    http = client or eonet_events.make_client(config)
    try:
        with provider_health.watch(
            "nasa_eonet", "events", errors=(eonet_events.ProviderError,)
        ):
            events = await eonet_events.fetch_events(http, config)
    finally:
        if owned:
            await http.aclose()
    fetched_at = utc_now()
    # Record the success first so a quiet window still reads as fresh.
    marker = insert(EonetFetch).values(feed=EONET_FEED, fetched_at=fetched_at)
    await session.execute(
        marker.on_conflict_do_update(
            index_elements=["feed"], set_={"fetched_at": marker.excluded.fetched_at}
        )
    )
    if not events:
        await session.commit()
        return 0
    statement = insert(NaturalEvent).values(
        [{**event, "fetched_at": fetched_at} for event in events]
    )
    await session.execute(
        statement.on_conflict_do_update(
            index_elements=["event_id"],
            set_={
                column: getattr(statement.excluded, column)
                for column in (*events[0], "fetched_at")
                if column != "event_id"
            },
        )
    )
    await session.commit()
    return len(events)
