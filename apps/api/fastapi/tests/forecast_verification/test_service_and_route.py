"""Nightly scoring and the organisation read route (#4102)."""

import runpy
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import event, select, text, update
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import ORMExecuteState
from sqlalchemy.util.concurrency import await_only

from src import verification_sources
from src.auth.models import User
from src.database import async_session_factory
from src.forecast_verification import jobs, scoring, service
from src.forecast_verification.models import DailyScore, ReferenceForecast
from src.organisations.models import MembershipRole, PlatformOrganisation
from src.verification_sources import ForecastDay, ObservedDay
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

pytestmark = pytest.mark.asyncio

URL = "/api/v1/forecast-verification/org/mbia"
TODAY = date(2027, 7, 25)
PRODUCT = uuid4()


def _forecast(
    day: date,
    max_c: str,
    min_c: str,
    rain: bool | None,
    revision: int = 1,
    **more: Any,
) -> ForecastDay:
    return ForecastDay(
        day=day,
        product_id=str(PRODUCT),
        revision=revision,
        published_at=datetime(day.year, day.month, day.day, tzinfo=UTC)
        - timedelta(hours=3),
        max_c=Decimal(max_c),
        min_c=Decimal(min_c),
        rain_expected=rain,
        **more,
    )


class Sources:
    """Stand-in sources, the way wxproducts and eRegister register theirs."""

    def __init__(self) -> None:
        self.forecasts: list[ForecastDay] = []
        self.observed: list[ObservedDay] = []
        self.asked: list[tuple[str, date, date]] = []

    async def forecast_days(self, first: date, last: date) -> list[ForecastDay]:
        self.asked.append(("forecast", first, last))
        return [f for f in self.forecasts if first <= f.day <= last]

    async def observed_days(
        self, station: str, first: date, last: date
    ) -> list[ObservedDay]:
        self.asked.append((station, first, last))
        return [o for o in self.observed if first <= o.day <= last]


@pytest.fixture
def sources(monkeypatch: pytest.MonkeyPatch) -> Sources:
    fake = Sources()
    monkeypatch.setattr(verification_sources, "_forecasts", fake.forecast_days)
    monkeypatch.setattr(verification_sources, "_observations", fake.observed_days)
    return fake


def _obs(
    day: date, max_c: str | None, min_c: str | None, rain: str | None, **more: Any
) -> ObservedDay:
    return ObservedDay(
        day=day,
        max_c=None if max_c is None else Decimal(max_c),
        min_c=None if min_c is None else Decimal(min_c),
        rain_mm=None if rain is None else Decimal(rain),
        **more,
    )


async def _stored(db: AsyncSession) -> dict[date, DailyScore]:
    rows = (await db.execute(select(DailyScore))).scalars().all()
    return {row.day: row for row in rows}


async def test_scoring_stores_errors_and_leaves_unobserved_days_open(
    db_async: AsyncSession, sources: Sources
) -> None:
    d1, d2, d3 = (TODAY - timedelta(days=n) for n in (1, 2, 3))
    sources.forecasts = [
        _forecast(d1, "31", "24", True),
        _forecast(d2, "30", "25", False),
        _forecast(d3, "31", "24", True),
    ]
    sources.observed = [
        _obs(
            d1, "30.5", None, "0", day_min_c=Decimal("24.9")
        ),  # rain called, none fell: false alarm
        _obs(d2, "30", "20", "3.0"),  # rain missed; no minimum of its 24 hours
    ]  # d3: nothing approved yet
    written = await service.score_recent(db_async, today=TODAY)
    await db_async.commit()
    assert written == 3
    # Today is left out; two days more are read for persistence.
    first = TODAY - timedelta(days=service.RESCORE_DAYS)
    assert sources.asked == [
        ("forecast", first, d1),
        ("78958", first - timedelta(days=2), d1),
    ]
    stored = await _stored(db_async)
    assert stored[d1].max_abs_error_c == Decimal("0.5")
    assert stored[d1].min_abs_error_c == Decimal("0.9")
    assert stored[d1].rain_outcome == "false_alarm"
    assert stored[d2].max_abs_error_c == Decimal("0.0")
    assert stored[d2].min_abs_error_c is None
    assert stored[d2].rain_outcome == "miss"
    # A day with no approved observation is stored unscored, never as zero error.
    assert stored[d3].observed_max_c is None
    assert stored[d3].max_abs_error_c is None
    assert stored[d3].rain_outcome is None


async def test_a_rerun_fills_in_a_late_approval_and_adds_no_rows(
    db_async: AsyncSession, sources: Sources
) -> None:
    day = TODAY - timedelta(days=1)
    sources.forecasts = [_forecast(day, "31", "24", True)]
    await service.score_recent(db_async, today=TODAY)
    await db_async.commit()
    assert (await _stored(db_async))[day].max_abs_error_c is None
    sources.observed = [_obs(day, "29", "23", "5")]
    await service.score_recent(db_async, today=TODAY)
    await db_async.commit()
    stored = await _stored(db_async)
    assert len(stored) == 1
    assert stored[day].max_abs_error_c == Decimal("2.0")
    assert stored[day].rain_outcome == "hit"


async def test_a_run_without_the_register_leaves_the_scores_as_they_are(
    db_async: AsyncSession, sources: Sources, monkeypatch: pytest.MonkeyPatch
) -> None:
    day = TODAY - timedelta(days=1)
    sources.forecasts = [_forecast(day, "31", "24", True)]
    sources.observed = [_obs(day, "30.0", "24.0", "5.0")]
    assert await service.score_recent(db_async, today=TODAY) == 1

    async def no_register(_station: str, _first: date, _last: date) -> None:
        return None

    monkeypatch.setattr(verification_sources, "_observations", no_register)
    assert await service.score_recent(db_async, today=TODAY) == 0

    row = (await _stored(db_async))[day]
    await db_async.refresh(row)
    assert (row.observed_max_c, row.max_abs_error_c) == (
        Decimal("30.0"),
        Decimal("1.0"),
    )


async def test_a_corrected_observation_replaces_the_score(
    db_async: AsyncSession, sources: Sources
) -> None:
    day = TODAY - timedelta(days=1)
    sources.forecasts = [_forecast(day, "31", "24", True)]
    sources.observed = [_obs(day, "29", None, None)]
    await service.score_recent(db_async, today=TODAY)
    await db_async.commit()
    assert (await _stored(db_async))[day].max_abs_error_c == Decimal(2)

    sources.observed = [_obs(day, "30", None, None)]
    await service.score_recent(db_async, today=TODAY)
    await db_async.commit()
    report = await service.verification(db_async, end=day, days=1)
    (row,) = report.days
    assert row.max_abs_error_c == 1.0


async def test_a_missing_forecast_has_no_score(
    db_async: AsyncSession, sources: Sources
) -> None:
    day = TODAY - timedelta(days=1)
    sources.observed = [_obs(day, "30", "24", "0")]
    assert await service.score_recent(db_async, today=TODAY) == 0
    report = await service.verification(db_async, end=day, days=1)
    assert report.days == []
    assert report.summary.max_mae_c is None
    assert report.summary.min_mae_c is None
    assert report.summary.csi is None


async def test_scoring_starts_on_january_first_2027(
    db_async: AsyncSession, sources: Sources
) -> None:
    first = date(2027, 1, 1)
    earlier = first - timedelta(days=1)
    sources.forecasts = [_forecast(day, "31", "24", True) for day in (earlier, first)]
    assert await service.score_recent(db_async, today=first + timedelta(days=1)) == 1
    assert set(await _stored(db_async)) == {first}


async def test_no_registered_source_writes_nothing(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(verification_sources, "_forecasts", None)
    assert await service.score_recent(db_async, today=TODAY) == 0
    assert await _stored(db_async) == {}


@pytest.mark.usefixtures("today")
async def test_the_job_scores_through_the_session_factory(
    db_async: AsyncSession, sources: Sources
) -> None:
    yesterday = service.grenada_today() - timedelta(days=1)
    sources.forecasts = [_forecast(yesterday, "31", "24", False)]
    sources.observed = [_obs(yesterday, "31", "24", "0")]
    assert await jobs.score_forecasts({}) == 1
    db_async.expire_all()
    assert (await _stored(db_async))[yesterday].rain_outcome == "correct_negative"


async def _org(
    db: AsyncSession, *, apps: tuple[str, ...] = ("gaa-admin",)
) -> tuple[PlatformOrganisation, User, User]:
    owner = await make_user(db)
    member = await make_user(db)
    org = await make_org(
        db,
        f"Met {uuid4().hex[:6]}",
        members=((owner, MembershipRole.OWNER), (member, MembershipRole.MEMBER)),
        apps=apps,
    )
    return org, owner, member


@pytest.fixture
def today(monkeypatch: pytest.MonkeyPatch) -> date:
    monkeypatch.setattr(service, "grenada_today", lambda: TODAY)
    return TODAY


async def _seed(db: AsyncSession, sources: Sources) -> list[date]:
    days = [TODAY - timedelta(days=n) for n in (1, 2, 3, 4)]
    sources.forecasts = [
        _forecast(days[0], "31", "24", True),  # hit
        _forecast(days[1], "31", "24", True),  # false alarm
        _forecast(days[2], "31", "24", False),  # miss
        _forecast(days[3], "31", "24", False),  # not yet approved
    ]
    sources.observed = [
        _obs(days[0], "30", "26", "2", day_min_c=Decimal(24)),
        _obs(days[1], "32", None, "0", day_min_c=Decimal(26)),
        _obs(days[2], "31", None, "1"),
    ]
    await service.score_recent(db, today=TODAY)
    await db.commit()
    return days


@pytest.mark.usefixtures("today")
async def test_the_route_returns_days_and_a_summary(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sources: Sources,
) -> None:
    days = await _seed(db_async, sources)
    org, owner, _ = await _org(db_async)
    response = await async_client.get(URL, headers=headers_for(owner, org.id))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["station_id"] == "78958"
    assert "national" in body["basis"]
    # The page names the register as the staff know it, and says what a day is.
    assert "wxRegister" in body["basis"]
    assert "from 7 AM to 7 AM" in body["basis"]
    assert (body["start"], body["end"]) == (
        (TODAY - timedelta(days=30)).isoformat(),
        (TODAY - timedelta(days=1)).isoformat(),
    )
    assert [d["day"] for d in body["days"]] == [d.isoformat() for d in days]
    first = body["days"][0]
    assert first["rain_outcome"] == "hit"
    assert first["max_abs_error_c"] == 1.0
    assert body["days"][3]["rain_outcome"] is None
    summary = body["summary"]
    assert summary["days_with_forecast"] == 4
    assert summary["max_scored_days"] == 3
    assert summary["max_mae_c"] == pytest.approx(0.667)
    assert summary["min_scored_days"] == 2
    assert summary["min_mae_c"] == pytest.approx(1.0)
    assert (summary["hits"], summary["misses"], summary["false_alarms"]) == (1, 1, 1)
    assert summary["correct_negatives"] == 0
    assert summary["hit_rate"] == 0.5
    assert summary["false_alarm_ratio"] == 0.5
    assert summary["csi"] == pytest.approx(0.333)


@pytest.mark.usefixtures("today")
@pytest.mark.parametrize("legacy_error", [False, True])
async def test_temperature_errors_agree_at_stored_precision(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sources: Sources,
    legacy_error: bool,
) -> None:
    day = TODAY - timedelta(days=1)
    sources.forecasts = [_forecast(day, "30.05", "24.05", None)]
    sources.observed = [_obs(day, "30.1", None, None, day_min_c=Decimal("24.1"))]
    await service.score_recent(db_async, today=TODAY)
    if legacy_error:
        # Previously the error could round up even though the stored sides match.
        await db_async.execute(
            update(DailyScore).values(
                max_abs_error_c=Decimal("0.1"), min_abs_error_c=Decimal("0.1")
            )
        )
    await db_async.commit()
    org, owner, _ = await _org(db_async)
    response = await async_client.get(URL, headers=headers_for(owner, org.id))
    assert response.status_code == 200, response.text
    body = response.json()
    (daily,) = body["days"]
    summary = body["summary"]
    assert daily["forecast_max_c"] == daily["observed_max_c"] == 30.1
    assert daily["forecast_min_c"] == daily["observed_min_c"] == 24.1
    assert daily["max_abs_error_c"] == summary["max_mae_c"] == 0.0
    assert daily["min_abs_error_c"] == summary["min_mae_c"] == 0.0
    assert summary["measures"]["maximum_c"]["mae"] == 0.0
    assert summary["measures"]["minimum_c"]["mae"] == 0.0
    if not legacy_error:
        stored = (await _stored(db_async))[day]
        assert stored.max_abs_error_c == stored.min_abs_error_c == Decimal("0.0")


@pytest.mark.usefixtures("today")
async def test_the_window_limits_the_days(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sources: Sources,
) -> None:
    await _seed(db_async, sources)
    org, owner, _ = await _org(db_async)
    headers = headers_for(owner, org.id)
    short = await async_client.get(URL, params={"days": 2}, headers=headers)
    assert [d["day"] for d in short.json()["days"]] == [
        (TODAY - timedelta(days=1)).isoformat(),
        (TODAY - timedelta(days=2)).isoformat(),
    ]
    assert short.json()["summary"]["hits"] == 1
    for bad in (0, service.MAX_DAYS + 1):
        refused = await async_client.get(URL, params={"days": bad}, headers=headers)
        assert refused.status_code == 422


@pytest.mark.usefixtures("today")
async def test_an_empty_window_has_null_rates(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, owner, _ = await _org(db_async)
    response = await async_client.get(URL, headers=headers_for(owner, org.id))
    assert response.status_code == 200, response.text
    summary = response.json()["summary"]
    assert response.json()["days"] == []
    assert summary["days_with_forecast"] == 0
    assert summary["max_mae_c"] is None
    assert summary["hit_rate"] is None
    assert summary["false_alarm_ratio"] is None
    assert summary["csi"] is None


@pytest.mark.usefixtures("today")
async def test_access_needs_the_entitlement_and_the_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, owner, member = await _org(db_async)
    # A plain member holds no verification key.
    assert (
        await async_client.get(URL, headers=headers_for(member, org.id))
    ).status_code == 403
    # An organisation without the gaa-admin entitlement is refused, owner or not.
    bare, bare_owner, _ = await _org(db_async, apps=())
    assert (
        await async_client.get(URL, headers=headers_for(bare_owner, bare.id))
    ).status_code == 403
    # No sign-in.
    assert (await async_client.get(URL)).status_code == 401
    # Barrels staff are not a bypass.
    assert (
        await async_client.get(URL, headers=headers_for(owner, bare.id))
    ).status_code in {403, 404}


async def test_a_row_keeps_wind_both_nights_and_persistence(
    db_async: AsyncSession, sources: Sources
) -> None:
    day = TODAY - timedelta(days=5)
    one = timedelta(days=1)
    sources.forecasts = [
        _forecast(
            day,
            "31",
            "24",
            None,
            tonight_min_c=Decimal("23"),
            wind_from_deg=45,
            wind_to_deg=90,
            wind_min_kt=Decimal(10),
            wind_max_kt=Decimal(15),
            gust_kt=Decimal(25),
        )
    ]
    sources.observed = [
        _obs(
            day - 2 * one,
            "28",
            "21",
            "0.2",
            wind_max_kt=Decimal(9),
            wind_hours=24,
            day_min_c=Decimal("20.5"),
        ),
        _obs(day - one, "29", "22", "0", wind_max_kt=Decimal(99), wind_hours=24),
        _obs(
            day,
            "30",
            "23.5",
            "4",
            wind_max_kt=Decimal(18),
            wind_mean_kt=Decimal(11),
            wind_dir_deg=100,
            wind_hours=20,
            gust_kt=Decimal(27),
            day_min_c=Decimal(25),
        ),
    ]
    await service.score_recent(db_async, today=TODAY)
    row = (await _stored(db_async))[day]
    assert (row.observed_tonight_min_c, row.observed_min_c) == (
        Decimal("23.5"),
        Decimal("25.0"),
    )
    assert row.min_abs_error_c == Decimal("1.0")
    # Known in the evening before: that day's maximum and its night, and the 24 hours of
    # minimum, rain and wind that ended that morning.
    assert (row.persistence_max_c, row.persistence_tonight_min_c) == (29, 22)
    assert row.persistence_min_c == Decimal("20.5")
    assert (row.persistence_rain, row.persistence_wind_max_kt) == (True, 9)
    assert (row.observed_wind_max_kt, row.observed_wind_hours) == (18, 20)
    assert (row.forecast_rain, row.rain_outcome) == (None, None)
    assert row.method == scoring.METHOD


async def test_persistence_is_the_whole_maximum_of_the_day_of_issue(
    db_async: AsyncSession, sources: Sources
) -> None:
    day = TODAY - timedelta(days=1)
    issue = day - timedelta(days=1)
    sources.forecasts = [
        replace(
            _forecast(day, "32", "24", None),
            published_at=datetime(issue.year, issue.month, issue.day, 22, tzinfo=UTC),
        )
    ]
    # Published at 18:00; the report of 20:00 made 30.6 of the 30.1 known by then.
    sources.observed = [_obs(issue, "30.6", None, None), _obs(day, "33", None, None)]

    await service.score_recent(db_async, today=TODAY)
    report = await service.verification(db_async, end=day, days=1)
    assert report.summary.measures.maximum_c.persistence_mae == 2.4
    assert report.summary.measures.maximum_c.skill == 0.583


async def test_the_wind_of_yesterday_waits_for_the_end_of_its_night(
    db_async: AsyncSession, sources: Sources
) -> None:
    day = TODAY - timedelta(days=1)
    sources.forecasts = [_forecast(day, "31", "24", None, wind_min_kt=Decimal(10))]
    sources.observed = [
        _obs(day, "30", "23", None, wind_max_kt=Decimal(12), wind_hours=19)
    ]
    await service.score_recent(db_async, today=TODAY)
    report = await service.verification(db_async, end=day, days=1)
    (row,) = report.days
    assert row.wind is not None
    assert row.wind.observed_hours == 19
    assert row.wind.error_kt is None
    assert row.wind.direction_right is None
    assert row.wind.window_complete is False
    await db_async.commit()
    db_async.expire_all()
    await service.score_recent(db_async, today=TODAY + timedelta(days=1))
    report = await service.verification(db_async, end=day, days=1)
    (row,) = report.days
    assert row.wind is not None
    assert row.wind.window_complete is True
    assert row.wind.error_kt == -2.0


@pytest.mark.parametrize("legacy_first", [True, False])
async def test_old_and_new_scores_survive_either_worker_order_and_downgrade(
    db_async: AsyncSession, sources: Sources, legacy_first: bool
) -> None:
    day = date(2027, 1, 10)
    sources.forecasts = [_forecast(day, "31", "24", True)]
    sources.observed = [_obs(day, "30", "20", "8", day_min_c=Decimal(25))]

    async def write_legacy() -> None:
        # The old upsert writes the night's minimum and same-morning rain.
        await db_async.execute(
            text(
                """
                INSERT INTO forecast_verification.daily_score (
                    station_id, day, forecast_product_id, forecast_revision,
                    forecast_published_at, observed_min_c, observed_rain_mm, scored_at
                )
                VALUES ('78958', :day, :product, 1, now(), 20, 2, now())
                ON CONFLICT (station_id, day) DO UPDATE SET
                    observed_min_c = excluded.observed_min_c,
                    observed_rain_mm = excluded.observed_rain_mm
                """
            ),
            {"day": day, "product": PRODUCT},
        )
        await db_async.commit()

    async def read_legacy() -> tuple[Decimal, Decimal]:
        row = (
            await db_async.execute(
                text(
                    """
                    SELECT observed_min_c, observed_rain_mm
                    FROM forecast_verification.daily_score
                    WHERE station_id = '78958' AND day = :day
                    """
                ),
                {"day": day},
            )
        ).one()
        return row.observed_min_c, row.observed_rain_mm

    if legacy_first:
        await write_legacy()
    await service.score_recent(db_async, today=day + timedelta(days=1))
    await db_async.commit()
    if not legacy_first:
        await write_legacy()

    (new,) = (await service.verification(db_async, end=day, days=1)).days
    assert (new.observed_min_c, new.observed_rain_mm) == (25, 8)
    assert await read_legacy() == (Decimal(20), Decimal(2))

    def downgrade(connection: Connection) -> None:
        versions = Path(__file__).parents[2] / "alembic" / "versions"
        migration = runpy.run_path(
            str(versions / "2027-01-16_forecast_verification_wind.py")
        )
        with Operations.context(MigrationContext.configure(connection)):
            migration["downgrade"]()

    await (await db_async.connection()).run_sync(downgrade)
    try:
        assert await read_legacy() == (Decimal(20), Decimal(2))
    finally:
        await db_async.rollback()


async def test_older_days_are_scored_again_once_when_the_rules_change(
    db_async: AsyncSession, sources: Sources
) -> None:
    old = TODAY - timedelta(days=200)
    sources.forecasts = [_forecast(old, "31", "24", True)]
    sources.observed = [_obs(old, "31", "24", "0")]
    assert await service.score_recent(db_async, today=old + timedelta(days=1)) == 1
    # As older rules left it.
    await db_async.execute(update(DailyScore).values(method=1, rain_outcome="hit"))
    await db_async.commit()
    db_async.expire_all()
    before = await service.verification(db_async, end=old, days=1)
    assert (before.days, before.summary.days_with_forecast) == ([], 0)
    assert before.waiting_days == 1
    assert await service.score_recent(db_async, today=TODAY) == 1
    assert (await _stored(db_async))[old].rain_outcome == "false_alarm"
    after = await service.verification(db_async, end=old, days=1)
    assert (after.summary.days_with_forecast, after.waiting_days) == (1, 0)
    # After that only the days of the look-back are read.
    sources.asked.clear()
    assert await service.score_recent(db_async, today=TODAY) == 0
    first = TODAY - timedelta(days=service.RESCORE_DAYS)
    assert sources.asked[0][1] == first


async def test_verification_uses_one_view_of_scores_during_rescoring(
    db_async: AsyncSession, sources: Sources
) -> None:
    days = await _seed(db_async, sources)
    await db_async.execute(
        update(DailyScore).where(DailyScore.day == days[0]).values(method=1)
    )
    await db_async.commit()

    async def rescore() -> None:
        await service.score_recent(db_async, today=TODAY)
        await db_async.commit()

    def before_reference_read(state: ORMExecuteState) -> None:
        # The reader has loaded the daily rows. Let the worker commit in its own
        # session before the reader continues to the reference forecasts.
        if (
            state.bind_mapper is not None
            and state.bind_mapper.class_ is ReferenceForecast
        ):
            await_only(rescore())

    async with async_session_factory() as reader:
        event.listen(reader.sync_session, "do_orm_execute", before_reference_read)
        try:
            report = await service.verification(reader, end=days[0], days=4)
        finally:
            event.remove(reader.sync_session, "do_orm_execute", before_reference_read)
        await reader.rollback()
        updated = await service.verification(reader, end=days[0], days=4)

    assert updated.waiting_days == 0
    assert updated.summary.days_with_forecast == 4
    assert [row.day for row in report.days] == days[1:]
    assert report.waiting_days == 1
    summary = report.summary
    assert summary.days_with_forecast == len(report.days)
    assert summary.max_scored_days == summary.measures.maximum_c.days == 2
    assert summary.min_scored_days == summary.measures.minimum_c.days == 1
    assert summary.rain_scored_days == summary.measures.rain.days == 2
    assert summary.hits == summary.measures.rain.hits == 0


@pytest.mark.usefixtures("today")
async def test_the_measures_name_their_days(
    async_client: httpx.AsyncClient, db_async: AsyncSession, sources: Sources
) -> None:
    days = [TODAY - timedelta(days=n) for n in range(6, 1, -1)]
    wind = {"wind_from_deg": 90, "wind_min_kt": Decimal(10), "wind_max_kt": Decimal(15)}
    sources.forecasts = [
        _forecast(day, "31", "24", rain, tonight_min_c=Decimal("24"), **wind)
        for day, rain in zip(days, (True, False, True, False, None), strict=True)
    ]
    seen = {"wind_mean_kt": Decimal(8), "wind_dir_deg": 100}
    lowest = (Decimal(24), Decimal(24), Decimal(24), Decimal(24), None)
    sources.observed = [
        _obs(
            day,
            max_c,
            "24",
            rain,
            wind_max_kt=Decimal(kt),
            wind_hours=hours,
            day_min_c=low,
            **seen,
        )
        for day, max_c, rain, kt, hours, low in zip(
            days,
            ("30", "34", "31", "30", None),
            ("1", "1", "0", "0", "3"),
            (12, 21, 15, 15, 15),
            (24, 24, 24, 24, 17),
            lowest,
            strict=True,
        )
    ]
    await service.score_recent(db_async, today=TODAY)
    await db_async.commit()
    org, owner, _ = await _org(db_async)
    response = await async_client.get(URL, headers=headers_for(owner, org.id))
    assert response.status_code == 200, response.text
    body = response.json()
    measures = body["summary"]["measures"]
    maximum = measures["maximum_c"]
    # Errors 1, -3, 0 and 1.
    assert (maximum["days"], maximum["bias"], maximum["mae"]) == (4, -0.25, 1.25)
    assert (maximum["share_within"], maximum["within"]) == (0.75, 2.0)
    assert maximum["small_sample"] is True
    # Persistence has no value for the first day; its errors are 4, 3 and 1.
    assert maximum["compared_days"] == 3
    assert maximum["compared_small_sample"] is True
    assert maximum["compared_mae"] == pytest.approx(1.333)
    assert maximum["persistence_mae"] == pytest.approx(2.667)
    assert maximum["skill"] == 0.5
    speed = measures["wind_kt"]
    # Errors 3, -6, 0 and 0; the last day has too few hours.
    assert (speed["days"], speed["mae"], speed["share_within"]) == (4, 2.25, 0.75)
    assert measures["wind_direction"]["days"] == 4
    assert measures["wind_direction"]["share_right"] == 1.0
    assert measures["tonight_minimum_c"]["days"] == 5
    assert measures["minimum_c"]["days"] == 4
    rain = measures["rain"]
    assert [rain[c] for c in ("hits", "misses", "false_alarms")] == [1, 1, 1]
    assert (rain["correct_negatives"], rain["frequency_bias"]) == (1, 1.0)
    assert (rain["false_alarm_rate"], rain["peirce"]) == (0.5, 0.0)
    assert measures["rain_not_given_days"] == 1
    assert measures["rain_shared_hours"] == 23
    # Persistence: the total two days earlier, so two days, both forecast wet.
    compared = measures["rain_compared"]
    assert compared["published"]["days"] == compared["persistence"]["days"] == 2
    assert compared["persistence"]["false_alarms"] == 2
    last = body["days"][0]
    assert last["wind"]["error_kt"] is None
    assert (last["wind"]["observed_max_kt"], last["wind"]["observed_hours"]) == (15, 17)
    assert last["wind"]["required_hours"] == scoring.WIND_HOURS_MIN
    # Nobody is named anywhere in the answer.
    assert "forecaster" not in response.text
