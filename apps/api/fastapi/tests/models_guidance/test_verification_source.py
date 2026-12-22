"""Day-ahead native IFS estimates through the registered verification source."""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src import verification_sources
from src.models_guidance import constants, models
from tests.naive_time import naive_utc

DAY = date(2026, 12, 10)
CYCLE = naive_utc(2026, 12, 9, 12)
MIDNIGHT = naive_utc(2026, 12, 10, 4)
FETCHED = MIDNIGHT - timedelta(microseconds=1)


def _series() -> dict[str, list[object]]:
    # Include one sample on either side of the Grenada day.
    first = naive_utc(2026, 12, 10, 3)
    return {
        "valid_times": [
            (first + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M:%SZ")
            for h in range(0, 30, 3)
        ],
        "temperature_c": [18, 23.1, 25, 27, 29, 28, 27, 26, 30.2, 35],
    }


async def _store(
    session: AsyncSession,
    *,
    cycle: datetime = CYCLE,
    fetched_at: datetime = FETCHED,
    model: str = "ifs",
    point: str = "mbia",
    series: dict[str, list[object]] | None = None,
) -> None:
    run = models.ModelGuidanceRun(model=model, run_time=cycle, fetched_at=fetched_at)
    session.add(run)
    await session.flush()
    session.add(
        models.ModelGuidanceSeries(
            run_id=run.id,
            point_key=point,
            latitude=12.004,
            longitude=-61.786,
            series=_series() if series is None else series,
        )
    )
    await session.flush()


async def test_previous_cycle_only(db_async: AsyncSession) -> None:
    await _store(db_async, cycle=naive_utc(2026, 12, 9))
    await _store(db_async, cycle=naive_utc(2026, 12, 10))
    await _store(db_async, model="aifs")
    await _store(db_async, point="lauriston")
    assert await verification_sources.native_reference(db_async, DAY) is None


@pytest.mark.parametrize("arrival", [MIDNIGHT, MIDNIGHT + timedelta(hours=1)])
async def test_rejects_late_arrival(db_async: AsyncSession, arrival: datetime) -> None:
    await _store(db_async, fetched_at=arrival)
    assert await verification_sources.native_reference(db_async, DAY) is None


async def test_grenada_day_boundaries(db_async: AsyncSession) -> None:
    await _store(db_async)
    reference = await verification_sources.native_reference(db_async, DAY)
    assert reference is not None
    assert reference.day == DAY
    assert reference.sampled_min_c == Decimal("23.1")  # 06 UTC
    assert reference.sampled_max_c == Decimal("30.2")  # 03 UTC the following day
    assert reference.source == "ecmwf-ifs025-native"
    assert "sampled estimates" in reference.label
    assert reference.cycle_time == CYCLE.replace(tzinfo=UTC)
    assert reference.fetched_at == FETCHED.replace(tzinfo=UTC)
    assert reference.attribution == constants.ATTRIBUTION["ifs"]
    assert reference.disclaimer == constants.GUIDANCE_DISCLAIMER


@pytest.mark.parametrize("gap", ["missing", "null", "duplicate", "misaligned"])
async def test_incomplete_series_returns_none(db_async: AsyncSession, gap: str) -> None:
    series = _series()
    if gap == "missing":
        series["valid_times"].pop(4)
        series["temperature_c"].pop(4)
    elif gap == "null":
        series["temperature_c"][4] = None
    elif gap == "duplicate":
        series["valid_times"].insert(4, series["valid_times"][4])
        series["temperature_c"].insert(4, 32)
    else:
        series["temperature_c"].pop()
    await _store(db_async, series=series)
    assert await verification_sources.native_reference(db_async, DAY) is None
