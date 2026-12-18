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


def test_r20mm_prcptot_sdii_known_values():
    days = series([0, 0.9, 1.0, 20.0, 19.9, 4.1, None])
    assert ci.r20mm(days) == 1  # 20.0 counts, 19.9 does not
    assert ci.prcptot(days) == 45.0  # 1.0 + 20.0 + 19.9 + 4.1; 0.9 is a dry day
    assert ci.sdii(days) == 11.25  # 45.0 over 4 wet days


def test_rain_sums_are_none_not_zero_when_unreported_and_sdii_needs_a_wet_day():
    assert ci.r20mm(series([None, None])) is None
    assert ci.prcptot(series([None])) is None
    assert ci.sdii(series([None])) is None
    dry = series([0, 0.5])
    assert ci.prcptot(dry) == 0.0  # reported and dry: a real zero
    assert ci.r20mm(dry) == 0
    assert ci.sdii(dry) is None  # no wet day to divide by


def test_rx5day_known_value_and_missing_day_breaks_windows():
    days = series([1, 2, 3, 10, 4, 0, 0, 30])
    assert ci.rx5day(days) == 44.0  # 10+4+0+0+30; 1+2+3+10+4 is only 20
    broken = series([5, 5, None, 5, 5, 5, 5])
    assert ci.rx5day(broken) is None  # no 5 consecutive reported days
    assert ci.rx5day(series([9, 9, 9, 9])) is None  # period too short
    assert ci.rx5day(series([1, 1, 1, 1, 1, 9, 9, 9, 9, 9])) == 45.0


def test_rx5day_calendar_gap_and_year_boundary():
    gap = [
        ci.DailyValue(date(2026, 3, 1), rain_mm=9),
        ci.DailyValue(date(2026, 3, 2), rain_mm=9),
        ci.DailyValue(date(2026, 3, 4), rain_mm=9),
        ci.DailyValue(date(2026, 3, 5), rain_mm=9),
        ci.DailyValue(date(2026, 3, 6), rain_mm=9),
    ]
    assert ci.rx5day(gap) is None
    # 28 Dec to 4 Jan: the window across New Year belongs to neither year.
    both = [
        ci.DailyValue(date(2025, 12, 28) + timedelta(days=i), rain_mm=r)
        for i, r in enumerate([0, 0, 50, 50, 50, 50, 1, 0])
    ]
    in_2025 = [d for d in both if d.day.year == 2025]
    in_2026 = [d for d in both if d.day.year == 2026]
    assert ci.rx5day(in_2025) is None  # only 4 days of December
    assert ci.rx5day(in_2026) is None  # only 4 days of January
    assert ci.rx5day(both) == 201.0  # a period holding both sees the window


def test_tx_threshold_counts_and_tmm():
    days = [
        ci.DailyValue(date(2026, 4, 1), tx=29.9, tn=22.0),
        ci.DailyValue(date(2026, 4, 2), tx=30.0, tn=24.0),
        ci.DailyValue(date(2026, 4, 3), tx=35.0, tn=25.0),
        ci.DailyValue(date(2026, 4, 4), tx=36.1),  # no Tn: counts for TX, not TMm
        ci.DailyValue(date(2026, 4, 5), tn=20.0),
    ]
    assert ci.txge30(days) == 3
    assert ci.txge35(days) == 2
    # TM = (TX + TN) / 2 on days with both: 25.95, 27.0, 30.0.
    assert ci.tmm(days) == 27.65
    assert ci.txge30([ci.DailyValue(date(2026, 4, 1), rain_mm=1)]) is None
    assert ci.txge35([]) is None
    assert ci.tmm([ci.DailyValue(date(2026, 4, 1), tx=30.0)]) is None


def test_compute_carries_the_new_indices():
    result = ci.compute(series([0, 25.0, 5.0, 5.0, 5.0, 5.0], tx=31.0, tn=23.0))
    assert result.r20mm == 1
    assert result.prcptot == 45.0
    assert result.sdii == 9.0
    assert result.rx5day == 45.0
    assert result.txge30 == 6
    assert result.txge35 == 0
    assert result.tmm == 27.0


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
            assert body["annual"]["r20mm"] == 0
            assert body["annual"]["prcptot"] == 12.0
            assert body["annual"]["sdii"] == 12.0
            assert body["annual"]["rx5day"] is None  # only two rain days
            assert body["annual"]["txge30"] == 1
            assert body["annual"]["txge35"] == 0
            assert body["annual"]["tmm"] == 27.8  # (32.5 + 23.1) / 2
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
