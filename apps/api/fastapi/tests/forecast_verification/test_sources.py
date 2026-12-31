"""The two registered sources of forecast verification (#4102): wxproducts forecasts
and approved eRegister observations."""

import json
from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime, timedelta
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


@pytest.mark.parametrize(
    ("corrected", "tonight"),
    [
        (datetime(2026, 12, 9, 23, 59, 59, tzinfo=UTC), Decimal(23)),
        (datetime(2026, 12, 10, 0, 0, tzinfo=UTC), Decimal(24)),
    ],
)
async def test_tonight_uses_the_last_version_saved_before_eight(
    weather: async_sessionmaker[AsyncSession], corrected: datetime, tonight: Decimal
) -> None:
    product = uuid4()
    await _revision(
        weather,
        product=product,
        revision=1,
        created=at(9, 21),
        day1={"minTemperature": "24", "day1Max": "31"},
    )
    await _revision(
        weather,
        product=product,
        revision=2,
        created=corrected,
        day1={"minTemperature": "23", "day1Max": "31"},
    )
    await _revision(
        weather,
        product=product,
        revision=3,
        created=at(10, 3),
        day1={"minTemperature": "20", "day1Max": "32"},
    )
    (day,) = await wx_source.forecast_days(DAY, DAY)
    assert (day.revision, day.max_c, day.tonight_min_c) == (3, Decimal(32), tonight)


async def test_an_outlook_first_published_after_eight_gives_tonight_nothing(
    weather: async_sessionmaker[AsyncSession],
) -> None:
    fields = {"minTemperature": "23", "day1Max": "31"}
    await _revision(
        weather, product=uuid4(), revision=1, created=at(10, 1), day1=fields
    )
    (day,) = await wx_source.forecast_days(DAY, DAY)
    assert (day.max_c, day.tonight_min_c) == (Decimal(31), None)


async def test_withdrawal_counts_even_if_the_draft_changed_issue_date(
    weather: async_sessionmaker[AsyncSession],
) -> None:
    product = uuid4()
    await _revision(weather, product=product, revision=1, created=at(9, 21))
    await _revision(
        weather,
        product=product,
        revision=2,
        created=at(9, 22),
        action="draft",
        issued="2026-12-10",
    )
    await _revision(
        weather,
        product=product,
        revision=3,
        created=at(9, 23),
        action="withdraw",
        issued="2026-12-10",
    )
    assert await wx_source.forecast_days(DAY, DAY) == []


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


@pytest.mark.parametrize("value", ["2600", "-60", "50.1"])
async def test_a_temperature_outside_the_range_is_missing(
    weather: async_sessionmaker[AsyncSession], value: str
) -> None:
    fields = {"day1Max": value, "day1Min": "24", "minTemperature": value}
    await _revision(
        weather, product=uuid4(), revision=1, created=at(9, 22), day1=fields
    )
    (day,) = await wx_source.forecast_days(DAY, DAY)
    assert (day.max_c, day.min_c, day.tonight_min_c) == (None, Decimal("24"), None)


@pytest.mark.parametrize(
    ("wind", "degrees", "speeds"),
    [
        (("E", "", "10", "15", "25"), (90, None), ("10", "15", "25")),
        (("NE", "ESE", "12", "", ""), (45, 112), ("12", None, None)),
        (("N", "NNE", "5", "10", ""), (360, 22), ("5", "10", None)),
        (("Variable", "", "5", "", ""), (None, None), ("5", None, None)),
        (("E", "Variable", "5", "400", "-3"), (None, None), ("5", None, None)),
    ],
)
async def test_the_wind_of_a_forecast(
    weather: async_sessionmaker[AsyncSession],
    wind: tuple[str, ...],
    degrees: tuple[int | None, int | None],
    speeds: tuple[str | None, ...],
) -> None:
    names = ("WindDirFrom", "WindDirTo", "WindSpeedMin", "WindSpeedMax", "WindGust")
    values = {f"day1{name}": said for name, said in zip(names, wind, strict=True)}
    await _revision(
        weather,
        product=uuid4(),
        revision=1,
        created=at(9, 22),
        day1={**values, "minTemperature": "23"},
    )
    (day,) = await wx_source.forecast_days(DAY, DAY)
    assert (day.wind_from_deg, day.wind_to_deg) == degrees
    assert (day.wind_min_kt, day.wind_max_kt, day.gust_kt) == tuple(
        None if speed is None else Decimal(speed) for speed in speeds
    )
    # The block Tonight has a minimum of its own.
    assert (day.tonight_min_c, day.min_c) == (Decimal("23"), Decimal("24"))


async def test_no_weather_database_means_no_forecasts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(wx_database, "create_session", lambda: None)
    assert await wx_source.forecast_days(DAY, DAY) == []


@pytest.mark.usefixtures("db_async")
@pytest.mark.parametrize("domain", ["wxproducts", "eregister"])
async def test_scoring_fails_on_a_missing_deployed_source(
    domain: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    from unittest.mock import AsyncMock

    from src.config import settings
    from src.forecast_verification import jobs, service

    monkeypatch.setattr(settings, "ENVIRONMENT", "staging")
    monkeypatch.setattr(service, "grenada_today", lambda: date(2027, 1, 2))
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
    await _reading(register, at(10, 11), air_temp="241")
    await _reading(
        register,
        at(10, 12),
        s3_max_temp="312",
        s3_min_temp="241",
        s3_rainfall_24h="0777",
    )
    # The total read at 08:00 the next morning is that of the 10th.
    await _reading(register, at(11, 12), s3_rainfall_24h="0123")
    await _reading(register, at(10, 22), s3_max_temp="318", s3_min_temp="250")
    # Not approved, so ignored whatever it says.
    await _reading(register, at(10, 19), state="draft", s3_max_temp="400")
    await _reading(register, at(10, 13), state="rejected", s3_min_temp="100")
    # An hourly air temperature never stands in for a recorded extreme.
    await _reading(register, at(10, 14), air_temp="45.0")
    # No total is due at another hour, so its period is not known.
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
    await _reading(register, at(10, 11), air_temp="243")
    await _reading(register, at(10, 12), s3_max_temp="330", s3_min_temp="243")
    assert await recorded() == (None, Decimal("24.3"))
    # The report of 14:00, stored five minutes early. Its minimum is not the night's.
    await _reading(register, at(10, 17, 55), s3_max_temp="315", s3_min_temp="220")
    assert await recorded() == (Decimal("31.5"), Decimal("24.3"))


async def _lows(day: date = DAY) -> tuple[Decimal | None, Decimal | None]:
    """The lowest of the night that ends on the day, and of its 24 hours from 07:00."""
    (found,) = await register_source.observed_days("78958", day, day)
    return found.min_c, found.day_min_c


async def _hours(
    register: AsyncSession, first: datetime, count: int, *but: datetime
) -> None:
    """A temperature of 27.0 in each of ``count`` hours, except those of ``but``."""
    for step in range(count):
        when = first + timedelta(hours=step)
        if when not in but:
            await _reading(register, when, air_temp="270")


async def test_a_low_after_seven_cannot_score_either_window(
    register: AsyncSession,
) -> None:
    await _hours(register, at(10, 12), 21)
    for hour in (9, 10, 11):
        await _reading(register, at(11, hour), air_temp="240")
    await _reading(register, at(11, 11, 30), air_temp="200")
    await _reading(register, at(11, 12), air_temp="210", s3_min_temp="240")
    (_, day), (night, _) = await _lows(), await _lows(DAY + timedelta(days=1))
    assert (night, day) == (Decimal("24.0"), Decimal("24.0"))


@pytest.mark.parametrize(
    ("at_seven", "at_eight"),
    [("244", "248"), ("244", "242"), (None, "248"), (None, "245")],
)
async def test_the_low_of_the_eight_o_clock_report_always_counts(
    register: AsyncSession, at_seven: str | None, at_eight: str
) -> None:
    await _hours(register, at(10, 12), 21)
    await _reading(register, at(11, 9), air_temp="251")
    await _reading(register, at(11, 10), air_temp="246")
    if at_seven is not None:
        await _reading(register, at(11, 11), air_temp=at_seven)
    await _reading(register, at(11, 12), air_temp=at_eight, s3_min_temp="241")
    (_, day), (night, _) = await _lows(), await _lows(DAY + timedelta(days=1))
    assert (night, day) == (Decimal("24.1"), Decimal("24.1"))


async def test_the_minima_of_a_night_and_of_a_day(register: AsyncSession) -> None:
    """The night runs from 18:00 to 07:00, the day from 07:00 to 07:00."""
    # 18:00 the evening before and 08:00: outside the night.
    await _reading(register, at(9, 22), air_temp="200")
    await _reading(register, at(10, 12), air_temp="245", s3_min_temp="241")
    assert await _lows() == (Decimal("24.1"), None)
    # 02:00 and 07:00 of the night, the second lower than the thermometer's minimum.
    await _reading(register, at(10, 6), air_temp="244", s3_min_temp="190")
    await _reading(register, at(10, 11), air_temp="240")
    # The next morning closes the 24 hours; its own reading is of the next day.
    await _hours(register, at(10, 13), 22)
    await _reading(register, at(11, 11), air_temp="238")
    await _reading(register, at(11, 12), air_temp="210", s3_min_temp="238")
    assert await _lows() == (Decimal("24.0"), Decimal("23.8"))


@pytest.mark.parametrize(
    ("hour", "night", "day"),
    [
        (at(9, 22), "24.1", "23.8"),  # 18:00: before both
        (at(9, 23), "20.0", "23.8"),  # 19:00: the first of the night
        (at(10, 11), "20.0", "23.8"),  # 07:00: the last of the night
        (at(10, 12), "24.1", "20.0"),  # 08:00: the first of the day
        (at(11, 11), "24.1", "20.0"),  # 07:00 the next morning: the last of the day
        (at(11, 12), "24.1", "23.8"),  # 08:00: after both
    ],
)
async def test_the_edges_of_the_night_and_of_the_day(
    register: AsyncSession, hour: datetime, night: str, day: str
) -> None:
    night_anchor, day_anchor = at(10, 9), at(11, 9)
    await _hours(
        register, at(9, 22), 39, hour, at(10, 12), at(11, 12), night_anchor, day_anchor
    )
    await _reading(register, night_anchor, air_temp="241")
    await _reading(register, day_anchor, air_temp="238")
    for morning, low in ((at(10, 12), "241"), (at(11, 12), "238")):
        air = "200" if morning == hour else "270"
        await _reading(register, morning, air_temp=air, s3_min_temp=low)
    if hour not in {at(10, 12), at(11, 12)}:
        await _reading(register, hour, air_temp="200")
    assert await _lows() == (Decimal(night), Decimal(day))


async def test_a_cold_shower_by_day_is_the_minimum_of_the_day(
    register: AsyncSession,
) -> None:
    await _hours(register, at(10, 13), 22, at(10, 19), at(11, 0), at(11, 6))
    await _reading(register, at(11, 11), air_temp="238")
    await _reading(register, at(10, 11), air_temp="241")
    await _reading(register, at(10, 12), s3_min_temp="241")
    await _reading(register, at(11, 12), s3_min_temp="238")
    # The report of 02:00 looks back 24 hours: 24.1 can be that of the night before.
    await _reading(register, at(11, 6), s3_min_temp="241")
    assert await _lows() == (Decimal("24.1"), Decimal("23.8"))
    # 15:00 in Grenada.
    await _reading(register, at(10, 19), air_temp="232")
    assert await _lows() == (Decimal("24.1"), Decimal("23.2"))
    # The report of 20:00: lower than that morning's, so it came after it.
    await _reading(register, at(11, 0), s3_min_temp="227")
    assert await _lows() == (Decimal("24.1"), Decimal("22.7"))


async def test_the_report_of_two_at_night_can_hold_the_minimum(
    register: AsyncSession,
) -> None:
    await _hours(register, at(10, 13), 23, at(11, 6))
    await _reading(register, at(10, 11), air_temp="241")
    await _reading(register, at(10, 12), s3_min_temp="241")
    await _reading(register, at(11, 6), s3_min_temp="225")
    await _reading(register, at(11, 12), s3_min_temp="238")
    assert await _lows() == (Decimal("24.1"), Decimal("22.5"))


async def test_a_low_that_can_be_of_the_night_before_leaves_the_day_open(
    register: AsyncSession,
) -> None:
    """Without the report of 08:00 nobody knows on which side of it 22.7 was."""
    await _hours(register, at(10, 13), 22, at(11, 0))
    await _reading(register, at(11, 11), air_temp="238")
    await _reading(register, at(11, 12), s3_min_temp="238")
    assert await _lows() == (None, Decimal("23.8"))
    await _reading(register, at(11, 0), s3_min_temp="227")
    assert await _lows() == (None, None)


async def test_a_whole_day_waits_for_the_report_of_the_next_morning(
    register: AsyncSession,
) -> None:
    await _reading(register, at(10, 11), air_temp="241")
    await _reading(register, at(10, 12), s3_min_temp="241")
    await _hours(register, at(10, 13), 22, at(11, 0))
    await _reading(register, at(11, 11), air_temp="250")
    assert await _lows() == (Decimal("24.1"), None)
    await _reading(register, at(11, 12), s3_min_temp="250")
    # As low as at 08:00: it can be that of the night before.
    await _reading(register, at(11, 0), s3_min_temp="241")
    assert await _lows() == (Decimal("24.1"), Decimal("25.0"))


async def test_a_day_with_too_few_hours_has_no_minimum(register: AsyncSession) -> None:
    await _reading(register, at(10, 11), air_temp="241")
    await _reading(register, at(10, 12), s3_min_temp="241")
    await _reading(register, at(11, 12), s3_min_temp="238")
    await _hours(register, at(10, 13), 17)
    # Stored early beside the reading of the hour itself: still one hour.
    await _reading(register, at(10, 17, 55), air_temp="270")
    assert await _lows() == (Decimal("24.1"), None)
    await _reading(register, at(11, 8), air_temp="238")
    assert await _lows() == (Decimal("24.1"), Decimal("23.8"))


async def test_a_stored_value_that_is_not_text_does_not_count(
    register: AsyncSession,
) -> None:
    await _reading(register, at(10, 18), s3_max_temp="312", wind_dir=90, wind_speed=12)
    await _reading(register, at(10, 22), s3_max_temp=450, s3_min_temp=100)
    await _reading(register, at(11, 12), s3_rainfall_24h=9998)
    (day,) = await register_source.observed_days("78958", DAY, DAY)
    assert (day.max_c, day.min_c) == (Decimal("31.2"), None)
    assert (day.rain_mm, day.wind_max_kt, day.wind_hours) == (None, None, 0)


async def test_a_superseded_reading_is_replaced_by_its_correction(
    register: AsyncSession,
) -> None:
    first = await _reading(register, at(10, 18), s3_max_temp="400")

    async def highest() -> Decimal | None:
        (day,) = await register_source.observed_days("78958", DAY, DAY)
        return day.max_c

    await register.execute(
        text(
            "UPDATE register_observations SET state = 'superseded', "
            "superseded_from = 'accepted' WHERE id = :id"
        ),
        {"id": first},
    )
    await register.commit()
    correction = await _reading(
        register, at(10, 18), state="draft", supersedes=first, s3_max_temp="310"
    )
    # The accepted reading counts until its correction is accepted.
    assert await highest() == Decimal("40.0")
    await register.execute(
        text(
            "UPDATE register_observations SET state = 'accepted', qc_at = :qc_at "
            "WHERE id = :id"
        ),
        {"id": correction, "qc_at": at(11, 9)},
    )
    await register.commit()
    assert await highest() == Decimal("31.0")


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
    # Stored five minutes before its hour.
    await _reading(register, at(11, 11, 55), s3_rainfall_24h="9999")
    (day,) = await register_source.observed_days("78958", DAY, DAY)
    assert day.rain_mm == Decimal("0.0")
    monkeypatch.setattr(register_database, "create_session", lambda: None)
    assert await register_source.observed_days("78958", DAY, DAY) is None


async def test_the_wind_runs_from_seven_to_seven(register: AsyncSession) -> None:
    knots = {"iw": "4"}
    # 11:00 UTC is 07:00 in Grenada: the last reading of the day before.
    await _reading(register, at(10, 11), wind_dir="09", wind_speed="40", **knots)
    # Stored a few minutes early, still the reading of 08:00.
    await _reading(register, at(10, 11, 50), wind_dir="35", wind_speed="10", **knots)
    await _reading(
        register, at(10, 18), wind_dir="01", wind_speed="20", wind_gust="31", **knots
    )
    await _reading(register, at(11, 3), wind_dir="00", wind_speed="00", **knots)
    await _reading(register, at(11, 11), wind_dir="02", wind_speed="10", **knots)
    await _reading(register, at(11, 12), wind_dir="18", wind_speed="50", **knots)
    # Not approved.
    await _reading(register, at(10, 20), state="draft", wind_dir="09", wind_speed="60")
    (day,) = await register_source.observed_days("78958", DAY, DAY)
    assert (day.wind_max_kt, day.wind_mean_kt) == (Decimal("20.0"), Decimal("10.0"))
    # 350, 10 and 20 degrees, the middle one twice as strong: round the north.
    assert (day.wind_dir_deg, day.wind_hours) == (8, 4)
    assert day.gust_kt == Decimal("31.0")


async def test_winds_that_cancel_out_have_no_direction(register: AsyncSession) -> None:
    await _reading(register, at(10, 14), wind_dir="09", wind_speed="10", iw="4")
    await _reading(register, at(10, 15), wind_dir="27", wind_speed="10", iw="4")
    (day,) = await register_source.observed_days("78958", DAY, DAY)
    assert (day.wind_dir_deg, day.wind_mean_kt) == (None, Decimal("10.0"))
    assert day.gust_kt is None


@pytest.mark.parametrize(("variable_kt", "direction"), [("10", 90), ("11", None)])
async def test_the_direction_rests_on_at_least_half_of_the_wind(
    register: AsyncSession, variable_kt: str, direction: int | None
) -> None:
    await _reading(register, at(10, 14), wind_dir="09", wind_speed="10", iw="4")
    # 99 is a variable wind: a speed without a direction.
    await _reading(register, at(10, 15), wind_dir="99", wind_speed=variable_kt, iw="4")
    # Calm hours outnumber the others and do not count against the direction.
    for hour in (16, 17, 18):
        await _reading(register, at(10, hour), wind_dir="00", wind_speed="00", iw="4")
    (day,) = await register_source.observed_days("78958", DAY, DAY)
    assert (day.wind_dir_deg, day.wind_hours) == (direction, 5)
