"""Core climate indices (#992): pure definitions and the public year route."""

import asyncio
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta

import httpx
import pytest
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncSession

from src.eregister import climate_cache, climate_public, database, public
from src.eregister import climate_indices as ci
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


@pytest.fixture(autouse=True)
def fresh_cache(monkeypatch):
    """No Redis and nothing cached: each test sees only its own readings."""
    monkeypatch.setattr(climate_cache, "_get_client", lambda: None)
    monkeypatch.setattr(climate_cache, "_local", None)
    monkeypatch.setattr(climate_cache, "_task", None)
    monkeypatch.setattr(climate_cache, "_failed_until", 0.0)
    monkeypatch.setattr(climate_cache, "_register_down_until", 0.0)


@pytest.fixture
def own_session(monkeypatch, register_db):
    """The shared calculation opens its own session: point it at the test database."""
    monkeypatch.setattr(
        database,
        "create_session",
        lambda: AsyncSession(register_db.bind, expire_on_commit=False),
    )


def period(days, start=None, end=None, *, max_missing=3, withheld=frozenset()):
    """compute() over the days' own span unless a period is given."""
    start = start or days[0].day
    end = end or days[-1].day
    return ci.compute(days, start, end, max_missing=max_missing, withheld=withheld)


def month_of(year, month, fill, overrides=None, drop=()):
    """Every day of a month with `fill` rain, some days replaced or missing."""
    first = date(year, month, 1)
    size = ((date(year + (month == 12), month % 12 + 1, 1)) - first).days
    out = []
    for i in range(size):
        day = first + timedelta(days=i)
        if i + 1 in drop:
            continue
        rain = (overrides or {}).get(i + 1, fill)
        out.append(ci.DailyValue(day, rain_mm=rain))
    return out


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
    result = period(days, max_missing=3)
    assert (result.tx_days, result.tn_days, result.rain_days_reported) == (3, 3, 0)
    assert result.tmm_days == 3
    assert result.expected_days == 4


def test_nothing_reported_is_none_not_zero():
    result = period([ci.DailyValue(D0)], D0, D0)
    for name in ("txx", "tnn", "rx1day", "r10mm", "cdd", "cwd"):
        assert getattr(result, name) is None
    assert result.cdd is None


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
    first, last = days[0].day, days[-1].day
    assert ci.rx5day(days, first, last) == 44.0  # 10+4+0+0+30; first window is 20
    broken = series([5, 5, None, 5, 5, 5, 5])
    # A window with a missing day has no total; the largest complete one counts.
    assert ci.rx5day(broken, broken[0].day, broken[-1].day) is None
    more = series([5, 5, None, 5, 5, 5, 5, 6])
    assert ci.rx5day(more, more[0].day, more[-1].day) == 26.0  # 5+5+5+5+6
    short = series([9, 9, 9, 9])
    assert ci.rx5day(short, short[0].day, short[-1].day) is None
    ten = series([1, 1, 1, 1, 1, 9, 9, 9, 9, 9])
    assert ci.rx5day(ten, ten[0].day, ten[-1].day) == 45.0


def test_rx5day_window_is_keyed_by_its_end_day():
    # 10 mm on 29 Mar to 2 Apr, dry on 28 Mar and 3 Apr.
    days = [
        ci.DailyValue(date(2026, 3, 28) + timedelta(days=i), rain_mm=r)
        for i, r in enumerate([0, 10, 10, 10, 10, 10, 0, 0])
    ]
    march = (date(2026, 3, 1), date(2026, 3, 31))
    april = (date(2026, 4, 1), date(2026, 4, 30))
    # No complete window ends in March (27 Mar is missing).
    assert ci.rx5day(days, *march) is None
    # April: the window ending 2 Apr starts 29 Mar (in March) and totals 50.
    assert ci.rx5day(days, *april) == 50.0
    # A window ending on day 1 to 4 counts for that month.
    for end_day in (1, 2, 3, 4):
        window = [
            ci.DailyValue(date(2026, 4, end_day) - timedelta(days=k), rain_mm=10)
            for k in range(5)
        ]
        assert ci.rx5day(window, *april) == 50.0
    # The same window ending on 5 Apr is wholly in April and still counts.
    assert (
        ci.rx5day(
            [
                ci.DailyValue(date(2026, 4, 1) + timedelta(days=i), rain_mm=10)
                for i in range(5)
            ],
            *april,
        )
        == 50.0
    )


def test_rx5day_calendar_gap_and_year_boundary():
    gap = [ci.DailyValue(date(2026, 3, d), rain_mm=9) for d in (1, 2, 4, 5, 6)]
    assert ci.rx5day(gap, date(2026, 3, 1), date(2026, 3, 31)) is None
    # 28 Dec to 4 Jan: the window ending 3 Jan has 50+50+50+50+1 = 201 and
    # belongs to the year it ENDS in (ETCCDI RR_kj); 2025 has no such window.
    both = [
        ci.DailyValue(date(2025, 12, 28) + timedelta(days=i), rain_mm=r)
        for i, r in enumerate([0, 0, 50, 50, 50, 50, 1, 0])
    ]
    assert ci.rx5day(both, date(2026, 1, 1), date(2026, 12, 31)) == 201.0
    assert ci.rx5day(both, date(2025, 1, 1), date(2025, 12, 31)) is None
    assert ci.rx5day(both, date(2026, 1, 1), date(2026, 1, 31)) == 201.0


def test_annual_rx5day_is_the_highest_monthly_value():
    days = month_of(2026, 1, 0.0, {31: 40.0}) + month_of(
        2026, 2, 0.0, {1: 40.0, 2: 40.0, 3: 5.0}
    )
    jan = ci.rx5day(days, date(2026, 1, 1), date(2026, 1, 31))
    feb = ci.rx5day(days, date(2026, 2, 1), date(2026, 2, 28))
    year = ci.rx5day(days, date(2026, 1, 1), date(2026, 12, 31))
    assert (jan, feb) == (40.0, 125.0)  # window ending 3 Feb: 0+40+40+40+5
    assert year == max(jan, feb)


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
    result = period(
        series([0, 25.0, 5.0, 5.0, 5.0, 5.0], tx=31.0, tn=23.0), max_missing=0
    )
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


@pytest.mark.usefixtures("own_session")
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
        notes=public_tests.IMPORTED,  # an imported draft counts, pending
    )
    # 00 UTC is 8 PM the day before in Grenada: it counts on its UTC date.
    await put(
        register_db,
        datetime(2026, 3, 6, 0, tzinfo=UTC),
        state="accepted",
        s3_max_temp="300",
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
            empty = (await client.get(URL, params={"year": 2024})).json()
            assert empty["climate"] is None
            # A year with no readings still lists the years that have some.
            assert [y["year"] for y in empty["years"]] == [2025, 2026]
            result = await client.get(URL, params={"year": 2026})
            assert "max-age=900" in result.headers["cache-control"]
            body = result.json()["climate"]
            assert body["provisional"] is True
            # Three days of 365 reported: the ETCCDI rule withholds every value.
            for name in (
                "txx",
                "tnn",
                "rx1day",
                "r10mm",
                "cdd",
                "cwd",
                "r20mm",
                "prcptot",
                "sdii",
                "rx5day",
                "txge30",
                "txge35",
                "tmm",
            ):
                assert body["annual"][name] is None
                assert body["months"][2][name] is None
            assert body["annual"]["incomplete"] == ["rain", "tx", "tn", "tm"]
            assert body["annual"]["expected_days"] == 365
            assert body["annual"]["rain_days_reported"] == 2
            assert (body["annual"]["tx_days"], body["annual"]["tn_days"]) == (2, 1)
            assert body["annual"]["tmm_days"] == 1
            assert body["months"][2]["expected_days"] == 31
            assert len(body["months"]) == 12
            assert body["months"][2]["txx_on"] is None
            assert "PRIVATE" not in result.text
            record = result.json()["years"]
            assert record[1]["annual"] == body["annual"]
            assert record[1]["provisional"] is True
            # One 2025 reading, rejected rows ignored: listed, nothing published.
            assert record[0]["annual"]["tx_days"] == 1
            assert record[0]["annual"]["txx"] is None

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
    assert result.annual.tx_days == 1  # the 20 Jun typo is not counted


# --- completeness (ETCCDI missing-data rule) ---------------------------------


def test_month_threshold_three_missing_days_publish_four_withhold():
    three = month_of(2026, 3, 2.0, drop=(5, 6, 7))  # 28 of 31 days
    four = month_of(2026, 3, 2.0, drop=(5, 6, 7, 8))  # 27 of 31 days
    first, last = date(2026, 3, 1), date(2026, 3, 31)
    ok = ci.compute(three, first, last, max_missing=3)
    assert ok.incomplete == ["tx", "tn", "tm"]  # no temperatures were reported
    assert ok.prcptot == 56.0
    assert ok.rain_days_reported == 28
    assert ok.expected_days == 31
    bad = ci.compute(four, first, last, max_missing=3)
    assert "rain" in bad.incomplete
    assert bad.rain_days_reported == 27
    for name in ("rx1day", "r10mm", "cdd", "cwd", "r20mm", "prcptot", "sdii", "rx5day"):
        assert getattr(bad, name) is None


def test_year_threshold_fifteen_vs_sixteen_missing_days():
    start, end = date(2026, 1, 1), date(2026, 12, 31)
    for missing, expect_withheld in ((15, False), (16, True)):
        days = [
            ci.DailyValue(start + timedelta(days=i), rain_mm=2.0)
            for i in range(365 - missing)
        ]
        result = ci.compute(days, start, end, max_missing=15)
        assert ("rain" in result.incomplete) is expect_withheld
        assert (result.prcptot is None) is expect_withheld


def test_year_is_missing_when_any_month_is_missing():
    start, end = date(2026, 1, 1), date(2026, 12, 31)
    days = [ci.DailyValue(start + timedelta(days=i), rain_mm=2.0) for i in range(365)]
    assert ci.compute(days, start, end, max_missing=15).prcptot == 730.0
    withheld = ci.compute(
        days, start, end, max_missing=15, withheld=frozenset({"rain"})
    )
    assert withheld.prcptot is None
    assert withheld.rx5day is None
    assert withheld.incomplete == ["rain", "tx", "tn", "tm"]


def test_completeness_is_counted_per_variable():
    first, last = date(2026, 3, 1), date(2026, 3, 31)
    days = [
        ci.DailyValue(
            first + timedelta(days=i),
            tx=31.0 if i < 28 else None,  # 3 Tx missing: complete
            tn=22.0 if i < 20 else None,  # 11 Tn missing: withheld
            rain_mm=1.0 if i < 31 else None,
        )
        for i in range(31)
    ]
    result = ci.compute(days, first, last, max_missing=3)
    assert result.incomplete == ["tn", "tm"]
    assert result.txx == 31.0
    assert result.txge30 == 28
    assert result.tnn is None
    assert result.tmm is None
    assert result.tx_days == 28
    assert result.tn_days == 20
    assert result.tmm_days == 20
    assert result.prcptot == 31.0


def test_unfinished_year_is_incomplete_not_low():
    start, end = date(2026, 1, 1), date(2026, 12, 31)
    days = [ci.DailyValue(start + timedelta(days=i), rain_mm=3.0) for i in range(212)]
    result = ci.compute(days, start, end, max_missing=15)
    assert result.prcptot is None
    assert result.rain_days_reported == 212
    assert result.expected_days == 365
    assert "rain" in result.incomplete


async def test_complete_year_publishes_with_window_from_previous_december(register_db):
    year_days = 365
    start = datetime(2025, 1, 1, 12, tzinfo=UTC)
    rows = {start + timedelta(days=i): "0000" for i in range(year_days)}
    rows.pop(start + timedelta(days=40))  # one missing day is within the rule
    rows[start] = "0300"  # 1 Jan 2025: 30.0 mm
    rows[start + timedelta(days=1)] = "0300"  # 2 Jan 2025: 30.0 mm
    for at, group in rows.items():
        await public_tests.put(
            register_db,
            at,
            state="accepted",
            s3_max_temp="310",
            s3_min_temp="230",
            s3_rainfall_24h=group,
        )
    for day in (29, 30, 31):  # previous December: before the year, inside the window
        await public_tests.put(
            register_db,
            datetime(2024, 12, day, 12, tzinfo=UTC),
            state="accepted",
            s3_rainfall_24h="0300",
        )
    result = await climate_public.climate_year(
        register_db, 2025, datetime(2026, 6, 1, tzinfo=UTC)
    )
    assert result is not None
    assert result.provisional is False
    annual, months = result.annual, result.months
    assert annual.incomplete == []
    assert annual.rain_days_reported == 364
    assert annual.tx_days == 364
    # Window ending 2 Jan 2025: 29, 30, 31 Dec, 1 and 2 Jan = 5 x 30 mm.
    assert months[0].rx5day == 150.0
    assert annual.rx5day == max(m.rx5day for m in months if m.rx5day is not None)
    assert annual.prcptot == 60.0
    assert annual.txge30 == 364
    assert annual.tmm == 27.0
    # The January total counts only January days, not the December ones.
    assert months[0].prcptot == 60.0


@pytest.mark.usefixtures("own_session")
async def test_years_keep_provisional_and_rx5day_per_year(register_db):
    for day, state in (
        (datetime(2024, 12, 31, 12, tzinfo=UTC), "draft"),
        (datetime(2023, 6, 1, 12, tzinfo=UTC), "accepted"),
        (datetime(2025, 1, 1, 12, tzinfo=UTC), "accepted"),
    ):
        # The 2024 draft is an imported one: a keyed draft does not count.
        await public_tests.put(
            register_db,
            day,
            state=state,
            s3_rainfall_24h="0100",
            notes=public_tests.IMPORTED,
        )
    years = await climate_public.climate_years(datetime(2026, 1, 1, tzinfo=UTC))
    assert [(y.year, y.provisional) for y in years] == [
        (2023, False),
        (2024, True),
        (2025, True),  # a draft in the Rx5day window reaching into 2025
    ]
    assert [y.annual.rain_days_reported for y in years] == [1, 1, 1]


@pytest.mark.usefixtures("own_session")
async def test_readings_before_1900_are_left_out(register_db):
    for day in (
        datetime(1, 1, 1, 12, tzinfo=UTC),
        datetime(1899, 12, 31, 12, tzinfo=UTC),
        datetime(1900, 1, 1, 12, tzinfo=UTC),
    ):
        await public_tests.put(register_db, day, s3_rainfall_24h="0100")
    now = datetime(2026, 1, 1, tzinfo=UTC)
    years = await climate_public.climate_years(now)
    assert [y.year for y in years] == [1900]
    first = await climate_public.climate_year(register_db, 1900, now)
    assert first is not None
    assert first.annual.rain_days_reported == 1
    assert await climate_public.climate_year(register_db, 1899, now) is None


# --- shared cache of the yearly values ----------------------------------------


def counted():
    calls: list[int] = []

    async def build():
        calls.append(1)
        await asyncio.sleep(0)  # let the other callers in
        return []

    return calls, build


class FakeRedis:
    def __init__(self):
        self.data: dict[str, str] = {}
        self.expiry: dict[str, int] = {}

    async def get(self, key):
        return self.data.get(key)

    async def set(self, key, value, *, ex, nx=False):
        if nx and key in self.data:
            return None
        self.data[key] = value
        self.expiry[key] = ex
        return True

    async def delete(self, key):
        self.data.pop(key, None)


async def test_concurrent_requests_calculate_once_without_redis():
    calls, build = counted()
    await asyncio.gather(*(climate_cache.cached_years(build) for _ in range(5)))
    assert len(calls) == 1


async def test_redis_entry_is_shared_and_the_lock_released(monkeypatch):
    redis = FakeRedis()
    monkeypatch.setattr(climate_cache, "_get_client", lambda: redis)
    calls, build = counted()
    await climate_cache.cached_years(build)
    monkeypatch.setattr(climate_cache, "_local", None)  # another process
    await climate_cache.cached_years(build)
    assert len(calls) == 1
    assert list(redis.data) == [climate_cache.KEY]
    assert redis.expiry[climate_cache.KEY] == climate_cache.TTL_SECONDS


async def test_another_process_calculating_is_waited_for(monkeypatch):
    class FinishesLater(FakeRedis):
        """The other process stores its result just after our claim is refused."""

        async def set(self, key, value, *, ex, nx=False):
            claimed = await super().set(key, value, ex=ex, nx=nx)
            if nx and not claimed:
                self.data[climate_cache.KEY] = "[]"
            return claimed

    redis = FinishesLater()
    redis.data[climate_cache.LOCK_KEY] = "1"
    monkeypatch.setattr(climate_cache, "_get_client", lambda: redis)
    calls, build = counted()
    assert await climate_cache.cached_years(build) == []
    assert calls == []


async def test_redis_fault_still_answers(monkeypatch):
    class Broken:
        async def get(self, *_args, **_kwargs):
            raise TimeoutError

        set = delete = get

    monkeypatch.setattr(climate_cache, "_get_client", Broken)
    calls, build = counted()
    assert await climate_cache.cached_years(build) == []
    assert await climate_cache.cached_years(build) == []
    assert len(calls) == 1


async def test_a_failing_calculation_is_answered_at_once_and_recovers(monkeypatch):
    redis = FakeRedis()
    monkeypatch.setattr(climate_cache, "_get_client", lambda: redis)
    calls: list[int] = []

    async def failing():
        calls.append(1)
        await asyncio.sleep(0)  # let the other callers in
        raise OSError("register down")

    results = await asyncio.gather(
        *(climate_cache.cached_years(failing) for _ in range(6)),
        return_exceptions=True,
    )
    assert [type(r) for r in results] == [climate_cache.YearsUnavailableError] * 6
    assert len(calls) == 1
    assert climate_cache.LOCK_KEY not in redis.data
    assert redis.expiry[climate_cache.FAILED_KEY] == climate_cache.FAILURE_TTL_SECONDS
    calls_after, working = counted()
    with pytest.raises(climate_cache.YearsUnavailableError):
        await climate_cache.cached_years(working)
    assert calls_after == []
    # The memory expires: the next request calculates again.
    redis.data.pop(climate_cache.FAILED_KEY)
    monkeypatch.setattr(climate_cache, "_failed_until", 0.0)
    assert await climate_cache.cached_years(working) == []
    assert len(calls_after) == 1


async def test_callers_stop_waiting_and_the_calculation_goes_on(monkeypatch):
    monkeypatch.setattr(climate_cache, "WAIT_SECONDS", 0.05)
    calls: list[int] = []
    finished = asyncio.Event()

    async def slow():
        calls.append(1)
        await finished.wait()
        return []

    async with asyncio.timeout(1):
        results = await asyncio.gather(
            *(climate_cache.cached_years(slow) for _ in range(6)),
            return_exceptions=True,
        )
    assert [type(r) for r in results] == [climate_cache.YearsUnavailableError] * 6
    finished.set()
    assert await climate_cache.cached_years(slow) == []
    assert len(calls) == 1


async def test_a_lock_taken_by_another_process_is_not_released(monkeypatch):
    redis = FakeRedis()
    monkeypatch.setattr(climate_cache, "_get_client", lambda: redis)

    async def build():
        redis.data[climate_cache.LOCK_KEY] = "another process"
        return []

    await climate_cache.cached_years(build)
    assert redis.data[climate_cache.LOCK_KEY] == "another process"


@pytest.mark.usefixtures("own_session")
async def test_the_year_is_served_when_the_yearly_values_fail(register_db, monkeypatch):
    await public_tests.put(
        register_db, datetime(2025, 3, 7, 12, tzinfo=UTC), s3_max_temp="300"
    )

    def broken(*_args):
        raise ValueError("unreadable")

    monkeypatch.setattr(climate_public, "_record_years", broken)

    async def override():
        yield register_db

    app.dependency_overrides[get_public_session] = override
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            result = await client.get(URL, params={"year": 2025})
            assert result.status_code == 200
            assert result.json()["years"] is None
            assert result.json()["climate"]["annual"]["tx_days"] == 1
            assert result.headers["cache-control"] == "public, max-age=15"
    finally:
        app.dependency_overrides.pop(get_public_session, None)


async def test_a_register_that_is_down_is_answered_at_once(monkeypatch):
    calls: list[int] = []

    async def down(*_args):
        calls.append(1)
        raise OperationalError("SELECT", {}, OSError("down"))

    monkeypatch.setattr(climate_public, "climate_year", down)
    monkeypatch.setattr(database, "create_session", lambda: None)

    async def override():
        yield object()

    app.dependency_overrides[get_public_session] = override
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            for _ in range(3):
                result = await client.get(URL, params={"year": 2025})
                assert result.status_code == 503
    finally:
        app.dependency_overrides.pop(get_public_session, None)
    assert len(calls) == 1


# --- odd readings, spells and unfinished years --------------------------------


def test_digits_the_decoders_cannot_read_are_skipped():
    for odd in ("\u00b2\u00b2\u00b2", "1\u00b23", "12\u00b24"):
        assert climate_public.rain_total_mm(odd) is None
        assert public.temperature(odd) is None
        assert public.rain(odd) == (None, False)
        assert public.rain_24h_mm(odd) is None
    days = climate_public.daily_values(
        [
            (
                datetime(2026, 3, 1, 12, tzinfo=UTC),
                {"s3_max_temp": "\u00b2\u00b2\u00b2"},
            ),
            (datetime(2026, 3, 2, 12, tzinfo=UTC), {"s3_max_temp": "300"}),
        ]
    )
    assert [(d.day.day, d.tx) for d in days] == [(2, 30.0)]


def test_a_spell_counts_in_the_year_it_ends():
    def on(first: date, rains: list[float]) -> list[ci.DailyValue]:
        return [
            ci.DailyValue(first + timedelta(days=i), rain_mm=rain)
            for i, rain in enumerate(rains)
        ]

    # Dry from 29 December to 3 January, wet around it.
    days = on(date(2025, 12, 28), [5, 0, 0, 0, 0, 0, 0, 5, 0])
    old = (date(2025, 1, 1), date(2025, 12, 31))
    new = (date(2026, 1, 1), date(2026, 12, 31))
    assert ci.cdd(days, new) == 6
    assert ci.cdd(days, old) is None  # its only dry days end in the next year
    assert ci.cwd(days, old) == 1
    full = ci.compute(days, *new, max_missing=366, carry_spells=True)
    assert full.cdd == 6
    assert ci.compute(days, *new, max_missing=366).cdd == 3  # months look inside


@pytest.mark.usefixtures("own_session")
async def test_year_route_carries_a_spell_and_marks_the_year_to_date(register_db):
    # Dry from 22 December 2024 to 15 January 2025; late December 2025 is now.
    start = datetime(2024, 12, 1, 12, tzinfo=UTC)
    for i in range(31 + 363):
        at = start + timedelta(days=i)
        dry = date(2024, 12, 22) <= at.date() <= date(2025, 1, 15)
        await public_tests.put(
            register_db, at, s3_rainfall_24h="0000" if dry else "0050"
        )
    now = datetime(2025, 12, 29, 12, tzinfo=UTC)
    new = await climate_public.climate_year(register_db, 2025, now)
    assert new is not None
    # Published with two days of the year still to come, so it must say so.
    assert new.to_date is True
    assert new.annual.prcptot is not None
    assert new.annual.cdd == 25
    assert new.months[0].cdd == 15
    years = await climate_public.climate_years(now)
    assert [(y.year, y.to_date) for y in years] == [(2024, False), (2025, True)]
    assert years[1].annual == new.annual
    later = await climate_public.climate_year(
        register_db, 2025, datetime(2026, 1, 1, 12, tzinfo=UTC)
    )
    assert later is not None
    assert later.to_date is False


def test_one_temperature_reading_makes_a_day():
    assert climate_public.day_temperatures([30.0], []) == (30.0, None)


# --- an hour counts once it is approved (#3041) -------------------------------

WHEN = datetime(2026, 3, 5, 12, tzinfo=UTC)
SPAN = (datetime(2026, 1, 1, tzinfo=UTC), datetime(2026, 4, 1, tzinfo=UTC))


async def rows_of(session):
    records = await climate_public._rows(session, *SPAN)
    return [(r["s3_max_temp"], r["pending"]) for r in records]


async def test_a_keyed_draft_does_not_count_and_an_imported_one_stays_pending(
    register_db,
):
    s = register_db
    await public_tests.keep(s, WHEN, state="accepted", s3_max_temp="310")
    await public_tests.keep(
        s, WHEN + timedelta(hours=1), state="draft", s3_max_temp="400"
    )
    await public_tests.keep(
        s, WHEN + timedelta(hours=2), state="qc_pending", s3_max_temp="401"
    )
    assert await rows_of(s) == [("310", False)]
    now = datetime(2026, 6, 1, tzinfo=UTC)
    year = await climate_public.climate_year(s, 2026, now)
    assert year is not None
    assert (year.annual.tx_days, year.provisional) == (1, False)
    await public_tests.keep(
        s,
        WHEN + timedelta(hours=3),
        state="draft",
        s3_max_temp="320",
        notes=public_tests.IMPORTED,
    )
    assert await rows_of(s) == [("310", False), ("320", True)]
    year = await climate_public.climate_year(s, 2026, now)
    assert year is not None
    assert year.provisional is True


async def test_a_keyed_draft_counts_once_it_is_accepted(register_db):
    s = register_db
    draft = await public_tests.keep(s, WHEN, state="draft", s3_max_temp="400")
    assert await rows_of(s) == []
    await public_tests.set_state(s, draft, "accepted")
    assert await rows_of(s) == [("400", False)]


async def test_a_waiting_correction_leaves_the_approved_version(register_db):
    s = register_db
    original = await public_tests.keep(
        s, WHEN, state="superseded", superseded_from="accepted", s3_max_temp="310"
    )
    correction = await public_tests.keep(
        s,
        WHEN,
        state="draft",
        supersedes=original,
        created_minutes=5,
        s3_max_temp="350",
    )
    assert await rows_of(s) == [("310", False)]
    await public_tests.set_state(s, correction, "accepted")
    assert await rows_of(s) == [("350", False)]


async def test_a_rejected_correction_and_a_reopened_hour(register_db):
    s = register_db
    original = await public_tests.keep(s, WHEN, state="accepted", s3_max_temp="310")
    await public_tests.keep(
        s,
        WHEN,
        state="rejected",
        supersedes=original,
        created_minutes=5,
        s3_max_temp="350",
    )
    assert await rows_of(s) == [("310", False)]
    await public_tests.set_state(s, original, "qc_pending")
    assert await rows_of(s) == []


# --- a spell across New Year (#3041) --------------------------------------------


@pytest.mark.usefixtures("own_session")
@pytest.mark.parametrize(
    ("waiting", "rain", "provisional"),
    [
        (date(2024, 12, 10), "0000", (True, True)),  # a day of the spell
        (date(2024, 12, 9), "0050", (True, True)),  # the day that broke it
        (date(2024, 12, 8), "0050", (True, False)),  # before it: 2024 only
        (date(2026, 1, 1), "0050", (False, True)),  # ends the spell of 31 December
        (date(2026, 1, 1), None, (False, False)),  # no rain total: decides nothing
    ],
)
async def test_a_spell_across_new_year_is_provisional_with_its_days(
    register_db, waiting, rain, provisional
):
    """Dry on 1 March 2024 and from 10 December 2024 to 5 January 2025."""
    dry_days = {
        date(2024, 3, 1),
        *(date(2024, 12, 10) + timedelta(i) for i in range(27)),
    }
    at = datetime(2024, 1, 1, 12, tzinfo=UTC)
    while at.date() <= date(2026, 1, 1):
        if at.date() != waiting:
            total = "0000" if at.date() in dry_days else "0050"
            await public_tests.put(register_db, at, s3_rainfall_24h=total)
        at += timedelta(days=1)
    await public_tests.put(
        register_db,
        datetime(waiting.year, waiting.month, waiting.day, 12, tzinfo=UTC),
        state="draft",
        notes=public_tests.IMPORTED,
        s3_max_temp="310",
        **({"s3_rainfall_24h": rain} if rain else {}),
    )
    now = datetime(2026, 1, 2, tzinfo=UTC)
    seen = []
    for year in (2024, 2025):
        summary = await climate_public.climate_year(register_db, year, now)
        assert summary is not None
        assert summary.annual.cdd is not None
        seen.append(summary.provisional)
    assert tuple(seen) == provisional
    years = await climate_public.climate_years(now)
    assert tuple(y.provisional for y in years[:2]) == provisional


async def test_a_waiting_day_outside_an_incomplete_year_marks_nothing(register_db):
    """Too few rain days: the year shows no spell, so its neighbours do not matter."""
    s = register_db
    for day in (date(2025, 12, 31), date(2026, 1, 1)):
        at = datetime(day.year, day.month, day.day, 12, tzinfo=UTC)
        await public_tests.put(
            s,
            at,
            state="accepted" if day.year == 2025 else "draft",
            notes=public_tests.IMPORTED,
            s3_rainfall_24h="0000",
        )
    summary = await climate_public.climate_year(
        s, 2025, datetime(2026, 1, 2, tzinfo=UTC)
    )
    assert summary is not None
    assert (summary.annual.cdd, summary.provisional) == (None, False)


SEASON_URL = "/api/v1/eregister/public/season-summary"
SEASON_END_MONTH = date(2025, 1, 1)
SEASON_FIRST = date(2024, 11, 1)


def season_days():
    days = []
    for offset in range(92):
        day = SEASON_FIRST + timedelta(days=offset)
        november = day.month == 11
        days.append(
            ci.DailyValue(
                day,
                tx=12.0 if november else 41.0,
                tn=8.0 if november else 20.0,
                rain_mm=1.0 if offset == 0 else 0.4,
            )
        )
    return days


def test_season_totals_and_daily_temperature_means():
    summary = ci.compute_season(season_days(), SEASON_END_MONTH)
    assert summary.rainfall_mm == 37.4
    assert summary.wet_days == 1
    assert summary.mean_tmax_c == 31.5
    assert summary.mean_tmin_c == 16.1
    assert summary.expected_days == 92
    assert (summary.rain_days_reported, summary.tx_days, summary.tn_days) == (
        92,
        92,
        92,
    )


@pytest.mark.parametrize("missing_days", [3, 4])
@pytest.mark.parametrize(
    ("field", "count", "incomplete", "withheld"),
    [
        (
            "rain_mm",
            "rain_days_reported",
            "incomplete_rain_months",
            ("rainfall_mm", "wet_days"),
        ),
        ("tx", "tx_days", "incomplete_tx_months", ("mean_tmax_c",)),
        ("tn", "tn_days", "incomplete_tn_months", ("mean_tmin_c",)),
    ],
)
def test_season_withholds_only_variables_missing_more_than_three_days(
    field, count, incomplete, withheld, missing_days
):
    days = season_days()
    for index in range(30, 30 + missing_days):
        days[index] = replace(days[index], **{field: None})
    summary = ci.compute_season(days, SEASON_END_MONTH)
    assert getattr(summary, count) == 92 - missing_days
    assert getattr(summary, incomplete) == (["2024-12"] if missing_days == 4 else [])
    for name in ("rainfall_mm", "wet_days", "mean_tmax_c", "mean_tmin_c"):
        assert (getattr(summary, name) is None) == (
            missing_days == 4 and name in withheld
        )


@pytest.mark.parametrize(
    ("end_month", "months", "expected_days"),
    [
        (date(2024, 1, 1), ("2023-11", "2023-12", "2024-01"), 92),
        (date(2024, 2, 1), ("2023-12", "2024-01", "2024-02"), 91),
    ],
)
def test_empty_season_covers_three_calendar_months(end_month, months, expected_days):
    summary = ci.compute_season([], end_month)
    assert summary.expected_days == expected_days
    assert summary.rain_days_reported == summary.tx_days == summary.tn_days == 0
    assert summary.rainfall_mm is summary.wet_days is None
    assert summary.mean_tmax_c is summary.mean_tmin_c is None
    assert summary.incomplete_rain_months == list(months)
    assert summary.incomplete_tx_months == list(months)
    assert summary.incomplete_tn_months == list(months)


@pytest.fixture
async def season_client():
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        yield client


@pytest.fixture
def season_session():
    def use(session):
        async def override():
            yield session

        app.dependency_overrides[get_public_session] = override

    yield use
    app.dependency_overrides.pop(get_public_session, None)


async def test_season_route_uses_the_public_register_days(
    register_db, season_client, season_session
):
    put = public_tests.put
    await put(
        register_db,
        datetime(2024, 11, 1, tzinfo=UTC),
        s3_max_temp="300",
        s3_min_temp="225",
        s3_rainfall_24h="0004",
    )
    await put(
        register_db,
        datetime(2024, 11, 1, 12, tzinfo=UTC),
        s3_max_temp="312",
        s3_rainfall_24h="0010",
    )
    await put(
        register_db,
        datetime(2025, 1, 31, 23, tzinfo=UTC),
        state="draft",
        notes=public_tests.IMPORTED,
        s3_rainfall_24h="0000",
    )
    await put(
        register_db,
        datetime(2025, 1, 30, tzinfo=UTC),
        state="draft",
        s3_max_temp="310",
    )
    await put(register_db, datetime(2025, 2, 1, tzinfo=UTC), s3_min_temp="235")
    season_session(register_db)

    result = await season_client.get(SEASON_URL, params={"month": "2025-01"})
    assert result.status_code == 200
    assert (
        result.headers["cache-control"]
        == "public, max-age=900, stale-while-revalidate=3600"
    )
    months = ["2024-11", "2024-12", "2025-01"]
    assert result.json() == {
        "summary": {
            "station_id": "78958",
            "period_start": "2024-11-01",
            "period_end": "2025-01-31",
            "rainfall_mm": None,
            "wet_days": None,
            "mean_tmax_c": None,
            "mean_tmin_c": None,
            "expected_days": 92,
            "rain_days_reported": 2,
            "tx_days": 1,
            "tn_days": 1,
            "incomplete_rain_months": months,
            "incomplete_tx_months": months,
            "incomplete_tn_months": months,
            "provisional": True,
        }
    }


@pytest.mark.parametrize("month", ["2025-13", "0000-01", "2025-1"])
async def test_season_route_validates_month(season_client, season_session, month):
    season_session(None)
    result = await season_client.get(SEASON_URL, params={"month": month})
    assert result.status_code == 422


@pytest.mark.parametrize("month", [datetime.now(UTC).strftime("%Y-%m"), "2099-02"])
async def test_season_route_leaves_open_periods_empty(
    season_client, season_session, month
):
    season_session(object())
    result = await season_client.get(SEASON_URL, params={"month": month})
    assert result.status_code == 200
    assert result.json() == {"summary": None}


async def test_season_route_remembers_an_unavailable_register(
    monkeypatch, season_client, season_session
):
    calls = []

    async def down(*_args):
        calls.append(1)
        raise OperationalError("SELECT", {}, OSError("down"))

    monkeypatch.setattr(climate_public, "_rows", down)
    season_session(object())
    for _ in range(2):
        result = await season_client.get(SEASON_URL, params={"month": "2025-02"})
        assert result.status_code == 503
        assert result.headers["cache-control"] == "no-store"
    assert len(calls) == 1
