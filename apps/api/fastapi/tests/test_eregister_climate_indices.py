"""Core climate indices (#992): pure definitions and the public year route."""

from datetime import UTC, date, datetime, timedelta

import httpx

from src.eregister import climate_indices as ci
from src.eregister import climate_public
from src.eregister.dependencies import get_public_session
from src.main import app
from tests import test_eregister_public as public_tests

register_db = public_tests.register_db

URL = "/api/v1/eregister/public/climate-indices"
D0 = date(2026, 3, 1)


def series(rains, **kw):
    return [
        ci.DailyValue(D0 + timedelta(days=i), rain_mm=r, **kw)
        for i, r in enumerate(rains)
    ]


def test_rainfall_indices_known_values():
    days = series([0, 0.4, 0.9, 12.0, 3.0, 1.0, 0, 55.5, 10.0, 0])
    assert ci.rx1day(days) == (55.5, date(2026, 3, 8))
    assert ci.r10mm(days) == 3  # 12.0, 55.5 and 10.0 (10 counts)
    assert ci.cdd(days) == 3  # days 1 to 3 under 1 mm
    assert ci.cwd(days) == 3  # 12.0, 3.0, 1.0 (1 mm is wet)


def test_runs_break_on_missing_total_and_calendar_gap():
    days = series([0, 0, None, 0, 0, 0])
    assert ci.cdd(days) == 3
    gap = [
        ci.DailyValue(date(2026, 3, 1), rain_mm=0),
        ci.DailyValue(date(2026, 3, 2), rain_mm=0),
        ci.DailyValue(date(2026, 3, 4), rain_mm=0),
    ]
    assert ci.cdd(gap) == 2
    assert ci.cwd(gap) == 0


def test_temperature_extremes_and_first_day_on_ties():
    days = [
        ci.DailyValue(date(2026, 4, 1), tx=31.0, tn=23.0),
        ci.DailyValue(date(2026, 4, 2), tx=33.4, tn=21.5),
        ci.DailyValue(date(2026, 4, 3), tx=33.4, tn=21.5),
        ci.DailyValue(date(2026, 4, 4)),
    ]
    assert ci.txx(days) == (33.4, date(2026, 4, 2))
    assert ci.tnn(days) == (21.5, date(2026, 4, 2))
    result = ci.compute(days)
    assert (result.tx_days, result.tn_days, result.rain_days_reported) == (3, 3, 0)


def test_nothing_reported_is_none_not_zero():
    result = ci.compute([])
    for name in ("txx", "tnn", "rx1day", "r10mm", "cdd", "cwd"):
        assert getattr(result, name) is None
    assert ci.compute([ci.DailyValue(D0)]).cdd is None


def test_rain_total_groups():
    assert climate_public.rain_total_mm("0125") == 12.5
    assert climate_public.rain_total_mm("9999") == 0.0
    assert climate_public.rain_total_mm("995") == 0.5
    assert climate_public.rain_total_mm("990") == 0.0
    assert climate_public.rain_total_mm("abc") is None
    assert climate_public.rain_total_mm("") is None


async def test_year_route(register_db):
    put = public_tests.put
    # Same UTC date: highest Tx, lowest Tn, highest rainfall win.
    await put(
        register_db,
        datetime(2026, 3, 5, 12, tzinfo=UTC),
        state="accepted",
        s3_max_temp="318",
        s3_min_temp="231",
        s3_rainfall_24h="0120",
        notes="PRIVATE NOTE",
    )
    await put(
        register_db,
        datetime(2026, 3, 5, 18, tzinfo=UTC),
        state="draft",
        s3_max_temp="325",
        s3_rainfall_24h="0030",
    )
    await put(
        register_db,
        datetime(2026, 3, 6, 12, tzinfo=UTC),
        state="accepted",
        s3_rainfall_24h="0000",
    )
    await put(  # rejected and other-year rows are ignored
        register_db,
        datetime(2026, 3, 7, 12, tzinfo=UTC),
        state="rejected",
        s3_max_temp="450",
    )
    await put(register_db, datetime(2025, 3, 7, 12, tzinfo=UTC), s3_max_temp="400")
    # A reading timed in the future is a typo and never counts.
    await put(
        register_db,
        datetime.now(UTC) + timedelta(days=2),
        state="draft",
        s3_max_temp="499",
    )

    async def override():
        yield register_db

    app.dependency_overrides[get_public_session] = override
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            assert (await client.get(URL)).status_code == 422
            assert (await client.get(URL, params={"year": 1800})).status_code == 422
            assert (await client.get(URL, params={"year": 2024})).json() == {
                "climate": None
            }
            result = await client.get(URL, params={"year": 2026})
            assert "max-age=900" in result.headers["cache-control"]
            body = result.json()["climate"]
            assert body["provisional"] is True
            assert body["annual"]["txx"] == 32.5
            assert body["annual"]["tnn"] == 23.1
            assert body["annual"]["rx1day"] == 12.0
            assert body["annual"]["r10mm"] == 1
            assert body["annual"]["cdd"] == 1
            assert len(body["months"]) == 12
            assert body["months"][2]["txx_on"] == "2026-03-05"
            assert body["months"][0]["txx"] is None
            assert "PRIVATE" not in result.text

        async def unavailable():
            yield None

        app.dependency_overrides[get_public_session] = unavailable
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            down = await client.get(URL, params={"year": 2026})
            assert down.status_code == 503
            assert down.headers["cache-control"] == "no-store"
    finally:
        app.dependency_overrides.pop(get_public_session, None)


async def test_future_timed_reading_is_excluded(register_db):
    now = datetime(2026, 6, 10, 12, tzinfo=UTC)
    await public_tests.put(
        register_db, datetime(2026, 6, 9, 12, tzinfo=UTC), s3_max_temp="310"
    )
    await public_tests.put(
        register_db, datetime(2026, 6, 20, 12, tzinfo=UTC), s3_max_temp="499"
    )
    result = await climate_public.climate_year(register_db, 2026, now)
    assert result is not None
    assert result.annual.txx == 31.0
