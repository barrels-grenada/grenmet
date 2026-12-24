"""The two registered sources of forecast verification (#4102): wxproducts forecasts
and approved eRegister observations."""

import json
from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from src import verification_sources
from src.domains import run_registrations
from src.eregister import database as register_database
from src.eregister import verification_source as register_source
from src.wxproducts import database as wx_database
from src.wxproducts import verification_source as wx_source
from tests.test_eregister_public import register_db as register_db
from tests.wxproducts.test_migrations import migrate

pytestmark = pytest.mark.asyncio

DAY = date(2026, 12, 10)


async def test_both_modules_register_their_source() -> None:
    run_registrations()
    assert verification_sources.sources_ready()
    assert verification_sources._forecasts is wx_source.forecast_days
    assert verification_sources._observations is register_source.observed_days


async def test_rain_chance_wording_and_percentages() -> None:
    expect = wx_source.rain_expected
    assert expect("Low") is False
    assert expect("medium") is True
    assert expect("High") is True
    assert expect("49") is False
    assert expect("50%") is True
    assert expect("") is None
    assert expect("showers") is None
    assert expect("150") is None


@pytest.fixture
async def weather(
    weather_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> AsyncGenerator[async_sessionmaker[AsyncSession]]:
    migrate(weather_engine)
    engine = create_async_engine(
        weather_engine.url.set(drivername="postgresql+asyncpg"), poolclass=NullPool
    )
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(wx_database, "create_session", lambda: sessions())
    yield sessions
    await engine.dispose()


async def _revision(
    sessions: async_sessionmaker[AsyncSession],
    *,
    product: UUID,
    revision: int,
    created: datetime,
    action: str = "publish",
    kind: str = "evening",
    issued: str = "2026-12-09",
    day1: dict[str, str] | None = None,
) -> None:
    values = {
        "issuedAt": issued,
        "day1Date": "2026-12-10",
        "day1Max": "31",
        "day1Min": "24",
        "day1RainChance": "High",
        **(day1 or {}),
    }
    content = json.dumps({"kind": kind, "values": values})
    async with sessions() as session:
        await session.execute(
            text(
                """
                INSERT INTO authored_products (id, kind, draft, revision, published)
                VALUES (:id, :kind, CAST(:content AS jsonb), :revision, NULL)
                ON CONFLICT (id) DO UPDATE SET revision = :revision
                """
            ),
            {"id": product, "kind": kind, "content": content, "revision": revision},
        )
        await session.execute(
            text(
                """
                INSERT INTO authored_product_revisions
                  (product_id, revision, action, content, actor_id, change_summary,
                   created_at)
                VALUES (:id, :revision, :action, CAST(:content AS jsonb), 'actor',
                        'test', :created)
                """
            ),
            {
                "id": product,
                "revision": revision,
                "action": action,
                "content": content,
                "created": created,
            },
        )
        await session.commit()


def at(day: int, hour: int, minute: int = 0) -> datetime:
    """A UTC instant on a December 2026 day."""
    return datetime(2026, 12, day, hour, minute, tzinfo=UTC)


async def test_the_forecast_is_the_last_revision_before_the_day_began(
    weather: async_sessionmaker[AsyncSession],
) -> None:
    product = uuid4()
    # Grenada midnight starting 10 December is 04:00 UTC.
    await _revision(weather, product=product, revision=1, created=at(9, 22))
    await _revision(
        weather,
        product=product,
        revision=2,
        created=at(10, 1),
        day1={"day1Max": "32", "day1RainChance": "Low"},
    )
    # Published after the day began: it must not create skill.
    await _revision(
        weather,
        product=product,
        revision=3,
        created=at(10, 5),
        day1={"day1Max": "29"},
    )
    found = await wx_source.forecast_days(DAY, DAY)
    assert len(found) == 1
    day = found[0]
    assert (day.day, day.product_id, day.revision) == (DAY, str(product), 2)
    assert day.published_at == at(10, 1)
    assert (day.max_c, day.min_c) == (Decimal("32"), Decimal("24"))
    assert day.rain_expected is False


async def test_a_withdrawn_or_late_only_forecast_is_not_a_forecast(
    weather: async_sessionmaker[AsyncSession],
) -> None:
    withdrawn, late = uuid4(), uuid4()
    await _revision(weather, product=withdrawn, revision=1, created=at(9, 22))
    await _revision(
        weather, product=withdrawn, revision=2, created=at(9, 23), action="withdraw"
    )
    await _revision(weather, product=late, revision=1, created=at(10, 6))
    assert await wx_source.forecast_days(DAY, DAY) == []


async def test_other_kinds_and_other_days_are_not_matched(
    weather: async_sessionmaker[AsyncSession],
) -> None:
    await _revision(
        weather, product=uuid4(), revision=1, created=at(9, 12), kind="morning"
    )
    # An evening issue whose day1 names another date is skipped.
    await _revision(
        weather,
        product=uuid4(),
        revision=1,
        created=at(9, 22),
        day1={"day1Date": "2026-12-11"},
    )
    assert await wx_source.forecast_days(DAY, DAY) == []


async def test_blank_or_odd_values_are_none_not_zero(
    weather: async_sessionmaker[AsyncSession],
) -> None:
    await _revision(
        weather,
        product=uuid4(),
        revision=1,
        created=at(9, 22),
        day1={"day1Max": "", "day1Min": "NaN", "day1RainChance": ""},
    )
    (day,) = await wx_source.forecast_days(DAY, DAY)
    assert (day.max_c, day.min_c, day.rain_expected) == (None, None, None)


async def test_no_weather_database_means_no_forecasts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(wx_database, "create_session", lambda: None)
    assert await wx_source.forecast_days(DAY, DAY) == []


@pytest.mark.parametrize("domain", ["wxproducts", "eregister"])
async def test_scoring_fails_on_a_missing_deployed_source(
    domain: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    from unittest.mock import AsyncMock

    from src.config import settings
    from src.forecast_verification import jobs

    monkeypatch.setattr(settings, "ENVIRONMENT", "staging")
    monkeypatch.setattr(wx_database, "create_session", lambda: None)
    monkeypatch.setattr(register_database, "create_session", lambda: None)
    if domain == "eregister":
        monkeypatch.setattr(
            verification_sources, "forecast_days", AsyncMock(return_value=[])
        )
    with pytest.raises(RuntimeError, match=f"{domain.upper()}_DATABASE_URL"):
        await jobs.score_forecasts({})


async def _reading(
    session: AsyncSession,
    observed_at: datetime,
    *,
    state: str = "accepted",
    supersedes: UUID | None = None,
    **workbook: object,
) -> UUID:
    identifier = uuid4()
    await session.execute(
        text(
            """
            INSERT INTO register_observations
              (id, station_id, kind, observed_at, body, state, actor_id, supersedes_id)
            VALUES (:id, '78958', 'SYNOP', :at, CAST(:body AS jsonb),
                    CAST(:state AS register_state), 'actor', :supersedes)
            """
        ),
        {
            "id": identifier,
            "at": observed_at,
            "body": json.dumps(workbook),
            "state": state,
            "supersedes": supersedes,
        },
    )
    await session.commit()
    return identifier


@pytest.fixture
def register(
    register_db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> AsyncSession:
    bind = register_db.bind
    monkeypatch.setattr(
        register_database,
        "create_session",
        lambda: AsyncSession(bind, expire_on_commit=False),
    )
    return register_db


async def test_only_approved_recorded_values_count(register: AsyncSession) -> None:
    # 12:00 UTC and 22:00 UTC are 08:00 and 18:00 in Grenada on 10 December.
    await _reading(
        register,
        at(10, 12),
        s3_max_temp="312",
        s3_min_temp="241",
        s3_rainfall_24h="0123",
    )
    await _reading(register, at(10, 22), s3_max_temp="318", s3_min_temp="250")
    # Not approved, so ignored whatever it says.
    await _reading(register, at(10, 19), state="draft", s3_max_temp="400")
    await _reading(register, at(10, 13), state="rejected", s3_min_temp="100")
    # An hourly air temperature never stands in for a recorded extreme.
    await _reading(register, at(10, 14), air_temp="45.0")
    # 02:00 UTC on 11 December is 22:00 on the 10th in Grenada.
    await _reading(register, at(11, 2), s3_rainfall_24h="0050")
    # 05:00 UTC on 11 December is 01:00 on the 11th: another day.
    await _reading(register, at(11, 5), s3_max_temp="299")
    found = {d.day: d for d in await register_source.observed_days("78958", DAY, DAY)}
    assert set(found) == {DAY}
    day = found[DAY]
    assert day.max_c == Decimal("31.8")
    assert day.min_c == Decimal("24.1")
    assert day.rain_mm == Decimal("12.3")


async def test_the_extremes_of_the_day_before_do_not_count(
    register: AsyncSession,
) -> None:
    """The reports of 02:00 and 08:00 in Grenada repeat the highest of the day before."""

    async def recorded() -> tuple[Decimal | None, Decimal | None]:
        (day,) = await register_source.observed_days("78958", DAY, DAY)
        return day.max_c, day.min_c

    await _reading(register, at(10, 6), s3_max_temp="330", s3_min_temp="221")
    assert await recorded() == (None, None)
    await _reading(register, at(10, 12), s3_max_temp="330", s3_min_temp="243")
    assert await recorded() == (None, Decimal("24.3"))
    # The report of 14:00, stored five minutes early.
    await _reading(register, at(10, 17, 55), s3_max_temp="315", s3_min_temp="243")
    assert await recorded() == (Decimal("31.5"), Decimal("24.3"))


async def test_a_stored_value_that_is_not_text_does_not_count(
    register: AsyncSession,
) -> None:
    await _reading(register, at(10, 18), s3_max_temp="312", s3_rainfall_24h="0123")
    await _reading(
        register, at(10, 22), s3_max_temp=450, s3_min_temp=100, s3_rainfall_24h=9998
    )
    (day,) = await register_source.observed_days("78958", DAY, DAY)
    assert (day.max_c, day.min_c) == (Decimal("31.2"), None)
    assert day.rain_mm == Decimal("12.3")


async def test_a_superseded_reading_is_replaced_by_its_correction(
    register: AsyncSession,
) -> None:
    first = await _reading(register, at(10, 18), s3_max_temp="400")
    await _reading(register, at(10, 18, 5), supersedes=first, s3_max_temp="310")
    (day,) = await register_source.observed_days("78958", DAY, DAY)
    assert day.max_c == Decimal("31.0")


async def test_a_day_without_a_recorded_value_has_none(
    register: AsyncSession,
) -> None:
    await _reading(register, at(10, 10), air_temp="30.0")
    (day,) = await register_source.observed_days("78958", DAY, DAY)
    assert (day.max_c, day.min_c, day.rain_mm) == (None, None, None)
    assert (
        await register_source.observed_days(
            "78958", date(2026, 12, 1), date(2026, 12, 2)
        )
        == []
    )


async def test_trace_rain_is_zero_and_no_register_database_is_empty(
    register: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _reading(register, at(10, 10), s3_rainfall_24h="9999")
    (day,) = await register_source.observed_days("78958", DAY, DAY)
    assert day.rain_mm == Decimal("0.0")
    monkeypatch.setattr(register_database, "create_session", lambda: None)
    assert await register_source.observed_days("78958", DAY, DAY) == []
