"""Day-ahead MBIA temperature estimates from stored native IFS runs (#2426)."""

from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import verification_sources
from src.utils.timezones import GRENADA, local_to_utc
from src.verification_sources import NativeReference

from . import constants, models

SOURCE = "ecmwf-ifs025-native"


def _samples(cycle: datetime, times: object, temperatures: object) -> list[Decimal]:
    """Require exactly one temperature per expected instant in extract's UTC format."""
    if not isinstance(times, list) or not isinstance(temperatures, list):
        return []
    if len(times) != len(temperatures):
        return []

    # Grenada midnight is 04 UTC. From yesterday's 12 UTC cycle the samples
    # inside that day run from 06 UTC (+18 h) through tomorrow's 03 UTC (+39 h).
    expected = {
        (cycle + timedelta(hours=step)).strftime("%Y-%m-%dT%H:%M:%SZ")
        for step in range(18, 42, 3)
    }
    samples: dict[str, Decimal] = {}
    for stamp, value in zip(times, temperatures, strict=True):
        if not isinstance(stamp, str) or stamp not in expected:
            continue
        if stamp in samples:
            return []
        if isinstance(value, bool) or not isinstance(value, int | float):
            return []
        temperature = Decimal(str(value))
        if not temperature.is_finite():
            return []
        samples[stamp] = temperature
    return list(samples.values()) if samples.keys() == expected else []


async def native_reference(session: AsyncSession, day: date) -> NativeReference | None:
    """Only the previous 12 UTC cycle, retrieved before the target day began."""
    cycle = datetime.combine(day - timedelta(days=1), time(12))
    start = local_to_utc(day, time.min, GRENADA)
    run = models.ModelGuidanceRun
    point = models.ModelGuidanceSeries
    result = await session.execute(
        select(
            run.fetched_at, point.series["valid_times"], point.series["temperature_c"]
        )
        .join(point, point.run_id == run.id)
        .where(
            run.model == "ifs",
            run.run_time == cycle,
            run.fetched_at >= cycle,
            run.fetched_at < start,
            point.point_key == "mbia",
        )
    )
    row = result.one_or_none()
    if row is None:
        return None
    fetched_at, times, temperatures = row
    samples = _samples(cycle, times, temperatures)
    if not samples:
        return None
    return NativeReference(
        day=day,
        source=SOURCE,
        label="ECMWF IFS at MBIA, sampled estimates from three-hourly temperatures",
        cycle_time=cycle.replace(tzinfo=UTC),
        fetched_at=fetched_at.replace(tzinfo=UTC),
        sampled_max_c=max(samples),
        sampled_min_c=min(samples),
        attribution=constants.ATTRIBUTION["ifs"],
        disclaimer=constants.GUIDANCE_DISCLAIMER,
    )


def register() -> None:
    verification_sources.register_native_reference(native_reference)
