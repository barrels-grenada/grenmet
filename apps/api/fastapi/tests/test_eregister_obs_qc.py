"""Automatic checks on station values (#1310): pure checks and the stored flags."""

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from alembic import command
from src.eregister import obs_qc, store
from src.eregister.obs_qc import Limits, Reading

ROOT = Path(__file__).resolve().parents[1]
T0 = datetime(2026, 12, 16, 12, 0, tzinfo=UTC)
ELEMENT = "air_temperature"


def past(*values: float, every: int = 10) -> list[Reading]:
    """Earlier readings, newest first, ``every`` minutes apart ending before T0."""
    return [
        Reading(T0 - timedelta(minutes=every * (i + 1)), v)
        for i, v in enumerate(values)
    ]


TEMP = Limits(
    range_min=-5,
    range_max=45,
    max_step=3,
    step_window_minutes=15,
    stuck_count=4,
    spike_window=6,
    spike_sigma=3,
)
SPIKY = Limits(spike_window=5, spike_sigma=3)
WINDOW = (20.0, 20.4, 19.8, 20.2, 20.1)

CASES = [
    ("no limits means no flags", 99.0, past(1), None, []),
    ("missing value is never flagged", None, past(1), TEMP, []),
    ("inside the range", 28.0, [], TEMP, []),
    ("above the range", 45.1, [], TEMP, [obs_qc.OUT_OF_RANGE]),
    ("below the range", -5.1, [], TEMP, [obs_qc.OUT_OF_RANGE]),
    ("on the range bound is fine", 45.0, [], TEMP, []),
    ("open lower bound", -90.0, [], Limits(range_max=45), []),
    ("step within the limit", 29.0, past(26.0), TEMP, []),
    ("step over the limit", 29.5, past(26.0), TEMP, [obs_qc.STEP]),
    ("falling step over the limit", 22.0, past(26.0), TEMP, [obs_qc.STEP]),
    ("step skipped past the window", 40.0, past(26.0, every=30), TEMP, []),
    ("step off when not configured", 40.0, past(26.0), Limits(stuck_count=9), []),
    ("stuck after four equal", 20.0, past(20.0, 20.0, 20.0), TEMP, [obs_qc.STUCK]),
    ("not stuck with a short run", 20.0, past(20.0, 20.0), TEMP, []),
    ("not stuck when one differs", 20.0, past(20.0, 20.5, 20.0), TEMP, []),
    ("spike against a varying window", 30.0, past(*WINDOW), SPIKY, [obs_qc.SPIKE]),
    ("no spike inside the spread", 20.5, past(*WINDOW), SPIKY, []),
    ("spike needs three samples", 99.0, past(20.0, 21.0), SPIKY, []),
    ("flat window is the stuck check's", 25.0, past(20.0, 20.0, 20.0, 20.0), SPIKY, []),
]


@pytest.mark.parametrize(
    ("label", "value", "previous", "limits", "expected"),
    CASES,
    ids=[c[0] for c in CASES],
)
def test_checks(
    label: str,
    value: float | None,
    previous: list[Reading],
    limits: Limits | None,
    expected: list[str],
) -> None:
    assert obs_qc.check_value(T0, value, previous, limits) == expected, label


def test_history_needed_covers_the_widest_check() -> None:
    assert Limits().history_needed() == 0
    assert Limits(range_max=1).history_needed() == 0
    assert TEMP.history_needed() == 6
    assert Limits(stuck_count=4).history_needed() == 3


# --- stored flags ---------------------------------------------------------------


@pytest.fixture
async def register(fresh_weather_engine: Engine) -> AsyncGenerator[AsyncSession]:
    config = Config(str(ROOT / "src/eregister/alembic.ini"))
    config.attributes["expected_database"] = fresh_weather_engine.url.database
    with fresh_weather_engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
    engine = create_async_engine(
        fresh_weather_engine.url.set(drivername="postgresql+asyncpg"),
        poolclass=NullPool,
    )
    async with AsyncSession(engine, expire_on_commit=False) as session:
        yield session
    await engine.dispose()


async def put(
    register: AsyncSession, minutes: int, value: float | None, element: str = ELEMENT
) -> None:
    await store.upsert_observation(
        register,
        station_id="78958",
        element=element,
        valid_time_utc=T0 + timedelta(minutes=minutes),
        source="sutron",
        value=value,
    )


async def limits_row(register: AsyncSession, sql: str) -> None:
    await register.execute(text(sql))
    await register.commit()


async def flags(register: AsyncSession) -> list[list[str]]:
    rows = await register.execute(
        text(
            "SELECT qc_flags FROM observations.observations"
            " ORDER BY valid_time_utc, element"
        )
    )
    return [r[0] for r in rows]


async def test_no_limits_means_nothing_is_flagged(register: AsyncSession) -> None:
    await put(register, 0, 99.0)
    await put(register, 10, -50.0)
    assert await flags(register) == [[], []]


async def test_flags_are_stored_and_never_block(register: AsyncSession) -> None:
    await limits_row(
        register,
        "INSERT INTO observations.qc_limits (element, range_min, range_max,"
        " max_step, step_window_minutes) VALUES ('air_temperature', -5, 45, 3, 15)",
    )
    await put(register, 0, 27.0)
    await put(register, 10, 31.0)
    await put(register, 20, 50.0)
    assert await flags(register) == [[], ["step"], ["out_of_range", "step"]]


async def test_a_station_row_overrides_the_default(register: AsyncSession) -> None:
    await limits_row(
        register,
        "INSERT INTO observations.qc_limits (station_id, element, range_max)"
        " VALUES ('78958', 'air_temperature', 30)",
    )
    await limits_row(
        register,
        "INSERT INTO observations.qc_limits (element, range_max)"
        " VALUES ('air_temperature', 100)",
    )
    await put(register, 0, 35.0)
    await put(register, 0, 35.0, element="dew_point")
    assert await flags(register) == [["out_of_range"], []]


async def test_a_resend_recomputes_the_flags(register: AsyncSession) -> None:
    await limits_row(
        register,
        "INSERT INTO observations.qc_limits (element, range_max)"
        " VALUES ('air_temperature', 40)",
    )
    await put(register, 0, 50.0)
    assert await flags(register) == [["out_of_range"]]
    await put(register, 0, 30.0)
    assert await flags(register) == [[]]


async def test_a_broken_limits_read_stores_the_value_unflagged(
    register: AsyncSession,
) -> None:
    await limits_row(register, "DROP TABLE observations.qc_limits")
    await put(register, 0, 50.0)
    assert await flags(register) == [[]]


@pytest.mark.parametrize(
    "sql",
    [
        "INSERT INTO observations.qc_limits (element, range_min, range_max) VALUES ('t', 5, 1)",
        "INSERT INTO observations.qc_limits (element, max_step) VALUES ('t', 3)",
        "INSERT INTO observations.qc_limits (element, stuck_count) VALUES ('t', 1)",
    ],
)
async def test_bad_limit_rows_are_refused(register: AsyncSession, sql: str) -> None:
    with pytest.raises(IntegrityError):
        await register.execute(text(sql))


async def test_flagged_listing_has_a_partial_index_and_uses_it(
    register: AsyncSession,
) -> None:
    """Migration eregister_0012: the qc-flags listing reads only flagged rows (#1310)."""
    definition = (
        await register.execute(
            text(
                "SELECT indexdef FROM pg_indexes WHERE schemaname = 'observations'"
                " AND indexname = 'observations_flagged_idx'"
            )
        )
    ).scalar_one()
    assert "cardinality(qc_flags) > 0" in definition
    assert "valid_time_utc DESC" in definition
    await register.execute(text("SET LOCAL enable_seqscan = off"))
    plan = (
        await register.execute(
            text(
                "EXPLAIN SELECT station_id FROM observations.observations"
                " WHERE cardinality(qc_flags) > 0"
                " ORDER BY valid_time_utc DESC LIMIT 10"
            )
        )
    ).scalars()
    assert "observations_flagged_idx" in "\n".join(plan)


# --- checks that suit the element -----------------------------------------------

EVERY_CHECK = (
    "INSERT INTO observations.qc_limits (element, max_step, step_window_minutes,"
    " stuck_count, spike_window, spike_sigma) VALUES ('{}', {}, 15, 6, 6, 3)"
)


async def series(
    register: AsyncSession, element: str, max_step: float, values: list[float]
) -> list[list[str]]:
    """Flags of ``values`` ten minutes apart, with every time check configured.

    The row is written directly, as one saved before the checks were fitted.
    """
    await limits_row(register, EVERY_CHECK.format(element, max_step))
    for index, value in enumerate(values):
        await put(register, index * 10, value, element=element)
    return await flags(register)


@pytest.mark.parametrize(
    ("element", "max_step", "values"),
    [
        ("wind_direction", 90, [350.0, 10.0]),
        ("wind_direction", 90, [10.0, 350.0]),
        ("wind_direction", 90, [90.0] * 6),
        ("wind_direction", 90, [80.0, 90.0, 100.0, 90.0, 80.0, 170.0]),
        ("precipitation", 90, [0.0] * 6),
        ("precipitation", 2, [0.0, 0.0, 0.2, 0.0, 6.0]),
        ("rainfall_24h", 2, [0.0] * 6 + [60.0]),
        ("max_temperature", 3, [31.0] * 6 + [26.0]),
        ("min_temperature", 3, [23.0] * 6 + [27.0]),
    ],
    ids=[
        "veer through north",
        "back through north",
        "steady trade wind",
        "no spike on direction",
        "dry hour",
        "first shower",
        "rainfall total",
        "held maximum, new period",
        "held minimum, new period",
    ],
)
async def test_normal_weather_is_not_flagged(
    register: AsyncSession, element: str, max_step: float, values: list[float]
) -> None:
    assert await series(register, element, max_step, values) == [[]] * len(values)


@pytest.mark.parametrize(
    "values", [[350.0, 100.0], [100.0, 350.0], [0.0, 180.0]], ids=str
)
async def test_a_large_turn_of_the_wind_is_still_a_step(
    register: AsyncSession, values: list[float]
) -> None:
    assert await series(register, "wind_direction", 90, values) == [[], ["step"]]


@pytest.mark.parametrize(
    ("element", "base"),
    [("air_temperature", 27.0), ("mean_sea_level_pressure", 1013.0)],
)
async def test_temperature_and_pressure_keep_every_check(
    register: AsyncSession, element: str, base: float
) -> None:
    values = [base] * 6 + [base + 0.5, base + 9.0]
    stored = await series(register, element, 3, values)
    assert stored[5] == ["stuck"]
    assert stored[7] == ["step", "spike"]
