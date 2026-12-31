"""The TAF verification route and the two sources it reads (#4102)."""

import asyncio
import dataclasses
import threading
from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from src import alert_sources, verification_sources
from src.auth.models import User
from src.aviation_reports import verification_source as report_source
from src.aviationmet import verification_source as taf_source
from src.aviationmet.models import Taf
from src.domains import run_registrations
from src.forecast_verification import taf_service
from src.forecast_verification.exceptions import ScoreUnderWay
from src.forecast_verification.schemas_taf import TafVerification
from src.models import ValidationErrorResponse
from src.organisations.models import MembershipRole, PlatformOrganisation
from src.rate_limit import limiter
from src.verification_sources import IssuedTaf, PeriodRefused, ReportText
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org
from tests.wxproducts.test_migrations import migrate

pytestmark = pytest.mark.asyncio

URL = "/api/v1/forecast-verification/org/tafs"
#: The month asked for, and the day in it on which these TAFs are valid.
MONTH = datetime(2026, 11, 1, tzinfo=UTC)
DAY = datetime(2026, 11, 10, tzinfo=UTC)
PERIOD = {"start": "2026-11-01", "end": "2026-11-30"}
#: As it is in use; the ``sources`` fixture lowers it.
LEAST = taf_service.MIN_TAFS
TAF = "TAF TGPY 092200Z 1000/1024 09010KT 9999 FEW018 TEMPO 1006/1010 5000 SHRA BKN016"


class Sources:
    """Stand-in sources, the way aviationmet and aviation_reports register theirs."""

    def __init__(self) -> None:
        self.tafs: dict[str, list[IssuedTaf]] = {}
        self.reports: list[ReportText] = []
        self.asked: list[tuple[str, datetime, datetime]] = []

    async def issued_tafs(
        self,
        _session: AsyncSession,
        organisation_id: str,
        aerodrome: str,
        start: datetime,
        stop: datetime,
    ) -> list[IssuedTaf]:
        self.asked.append((aerodrome, start, stop))
        return self.tafs.get(organisation_id, [])

    async def reports_between(
        self, aerodrome: str, start: datetime, stop: datetime
    ) -> list[ReportText]:
        self.asked.append((aerodrome, start, stop))
        return [r for r in self.reports if start <= r.observed_at < stop]


@pytest.fixture
def sources(monkeypatch: pytest.MonkeyPatch) -> Sources:
    fake = Sources()
    fake.reports = [
        ReportText(
            at := DAY + timedelta(hours=hour),
            f"METAR TGPY {at:%d%H}00Z 10012KT {'5000 SHRA' if hour == 7 else '9999'} "
            "FEW018 28/24 Q1013 NOSIG",
            issued_at=at,
        )
        for hour in range(-1, 26)
    ]
    # These tests look at one TAF; the least number has a test of its own.
    monkeypatch.setattr(taf_service, "MIN_TAFS", 1)
    monkeypatch.setattr(verification_sources, "_tafs", fake.issued_tafs)
    monkeypatch.setattr(verification_sources, "_reports", fake.reports_between)
    return fake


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


async def test_the_route_scores_the_organisations_tafs(
    async_client: httpx.AsyncClient, db_async: AsyncSession, sources: Sources
) -> None:
    org, owner, _ = await _org(db_async)
    sources.tafs[org.id] = [
        IssuedTaf(DAY - timedelta(hours=2), TAF),
        IssuedTaf(DAY - timedelta(hours=1), "TAF TGPY NONSENSE"),
    ]
    outside = DAY - timedelta(hours=2)
    sources.reports += [
        ReportText(outside, "METAR TGPY ????", issued_at=outside),
        ReportText(
            outside,
            "METAR TGPY 092200Z AUTO /////KT //// // ////// //// Q////",
            issued_at=outside,
        ),
    ]
    response = await async_client.get(
        URL, params=PERIOD, headers=headers_for(owner, org.id)
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["aerodrome"], body["start"], body["end"]) == (
        "TGPY",
        "2026-11-01",
        "2026-11-30",
    )
    assert body["coverage"] == {
        "tafs_expected": 120,
        "tafs_scored": 1,
        "tafs_unreadable": 1,
        "reports_unreadable": 2,
        "observed_rate": 1.0,
    }
    overall = body["overall"]
    assert overall["visibility"]["hours"] == 24.0
    rain = next(w for w in overall["weather"] if w["phenomenon"] == "rain")
    # The shower came at 07Z for an hour. TEMPO was justified around it and counted
    # as right; for the rest of its four hours it was a false alarm or gave way.
    assert (rain["hours_observed"], rain["pod"]) == (1.0, 1.0)
    assert rain["false_alarm_hours"] == 2.0
    tempo = {t["element"]: t for t in body["tempo"]}
    assert tempo["weather"]["hours"] == 4.0
    assert tempo["weather"]["justified_rate"] == 0.5
    assert tempo["weather"]["hit_rate"] == 0.5
    assert tempo["weather"]["hurt_rate"] == 0.5
    assert tempo["gust"]["justified_rate"] is None
    assert overall["moderate_rain"]["hours_observed"] == 1.0
    accuracy = {row["element"]: row for row in body["icao_accuracy"]}
    assert accuracy["wind_speed"] == {
        "element": "wind_speed",
        "hours": 24.0,
        "within_rate": 1.0,
        "minimum_rate": 0.8,
    }
    assert set(accuracy) == {
        "wind_direction",
        "wind_speed",
        "visibility",
        "precipitation",
        "cloud_amount",
        "cloud_height",
    }
    assert [row["element"] for row in body["skill"]] == [
        "ceiling",
        "visibility",
        "flight_category",
        "wind",
    ]
    assert [(p["from_hour"], p["to_hour"]) for p in body["projections"]] == [
        (0, 3),
        (3, 6),
        (6, 12),
        (12, 18),
        (18, 24),
        (24, 30),
    ]
    # Reports are read from before the first TAF to past the end of the longest one.
    after = MONTH + timedelta(days=30)
    assert sources.asked == [
        ("TGPY", MONTH, after),
        ("TGPY", MONTH - timedelta(hours=6), after + timedelta(hours=36)),
    ]


async def test_another_organisations_tafs_are_never_scored(
    async_client: httpx.AsyncClient, db_async: AsyncSession, sources: Sources
) -> None:
    org, owner, _ = await _org(db_async)
    other, _, _ = await _org(db_async)
    sources.tafs[other.id] = [IssuedTaf(DAY - timedelta(hours=2), TAF)]
    response = await async_client.get(
        URL, params=PERIOD, headers=headers_for(owner, org.id)
    )
    assert response.status_code == 422, response.text
    assert "this period has 0" in response.json()["detail"]


def _six_hourly(count: int) -> list[IssuedTaf]:
    """TAFs from 00Z on ``DAY`` on, one every six hours, each two hours ahead."""
    starts = [DAY + timedelta(hours=6 * i) for i in range(count)]
    return [
        IssuedTaf(
            at - timedelta(hours=2),
            f"TAF TGPY {at - timedelta(hours=2):%d%H%M}Z "
            f"{at:%d%H}/{at + timedelta(hours=24):%d%H} 09010KT 9999 FEW018",
        )
        for at in starts
    ]


async def test_the_score_of_a_few_tafs_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sources: Sources,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert LEAST == 10
    monkeypatch.setattr(taf_service, "MIN_TAFS", LEAST)
    org, owner, _ = await _org(db_async)
    sources.reports = [
        ReportText(
            at := DAY + timedelta(hours=hour),
            f"METAR TGPY {at:%d%H}00Z 10012KT 9999 FEW018 28/24 Q1013",
            issued_at=at,
        )
        for hour in range(-1, 100)
    ]

    async def ask() -> httpx.Response:
        return await async_client.get(
            URL, params=PERIOD, headers=headers_for(owner, org.id)
        )

    # One that cannot be read is not one more.
    sources.tafs[org.id] = [*_six_hourly(LEAST - 1), IssuedTaf(DAY, "TAF TGPY ?")]
    refused = await ask()
    assert refused.status_code == 422
    assert refused.json()["detail"] == (
        "A score needs at least 10 TAFs that can be compared with reports, and this "
        "period has 9. It describes a month of forecasts, not a single TAF."
    )
    # In the shape the contract gives for every 422.
    assert ValidationErrorResponse.model_validate(refused.json()).errors == []
    sources.tafs[org.id] = _six_hourly(LEAST)
    scored = await ask()
    assert scored.status_code == 200, scored.text
    assert scored.json()["coverage"]["tafs_scored"] == LEAST


async def test_the_filters(
    async_client: httpx.AsyncClient, db_async: AsyncSession, sources: Sources
) -> None:
    org, owner, _ = await _org(db_async)
    sources.tafs[org.id] = [
        IssuedTaf(DAY - timedelta(hours=2), TAF),
        _six_hourly(2)[1],
    ]
    headers = headers_for(owner, org.id)
    six = await async_client.get(
        URL, params={**PERIOD, "start_hour": 6}, headers=headers
    )
    assert six.json()["coverage"]["tafs_expected"] == 30
    assert six.json()["coverage"]["tafs_scored"] == 1
    twelve = await async_client.get(
        URL, params={**PERIOD, "start_hour": 12}, headers=headers
    )
    assert twelve.status_code == 422
    plain = await async_client.get(
        URL, params={**PERIOD, "include_groups": False}, headers=headers
    )
    assert plain.json()["tempo_prob_included"] is False
    assert plain.json()["tempo"][0]["hours"] == 0.0


@pytest.mark.parametrize(
    "bad",
    [
        {"aerodrome": "tgpy"},
        {"aerodrome": "TGPY'"},
        {"start_hour": 5},
        {"start": "2026-11-30", "end": "2026-11-01"},
        {"start": "2026-11-01", "end": "2026-11-29"},
        {"start": "2026-11-02", "end": "2026-11-30"},
        {"start": "2026-10-01", "end": "2026-11-30"},
        {"start": "2026-11-10", "end": "2026-11-10"},
        {"start": "2026-11-10"},
        {"start": "2099-01-01", "end": "2099-01-31"},
        {"start": "0001-01-01", "end": "0001-01-31"},
        {"start": "9999-12-01", "end": "9999-12-31"},
    ],
)
async def test_what_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sources: Sources,
    bad: dict[str, str | int],
) -> None:
    org, owner, _ = await _org(db_async)
    response = await async_client.get(
        URL, params=bad, headers=headers_for(owner, org.id)
    )
    assert response.status_code == 422
    assert sources.asked == []


async def test_access_needs_the_entitlement_and_the_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession, sources: Sources
) -> None:
    org, owner, member = await _org(db_async)
    bare, bare_owner, _ = await _org(db_async, apps=())
    assert (await async_client.get(URL)).status_code == 401
    for user, organisation in ((member, org), (bare_owner, bare)):
        refused = await async_client.get(
            URL, headers=headers_for(user, organisation.id)
        )
        assert refused.status_code == 403
    outsider = await async_client.get(URL, headers=headers_for(owner, bare.id))
    assert outsider.status_code == 404
    assert sources.asked == []


async def test_a_missing_weather_database_is_an_error_not_an_empty_sky(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sources: Sources,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    org, owner, _ = await _org(db_async)
    sources.tafs[org.id] = [IssuedTaf(DAY - timedelta(hours=2), TAF)]
    monkeypatch.setattr(verification_sources, "_reports", report_source.reports_between)

    async def refused() -> AsyncGenerator[AsyncSession]:
        raise ConnectionRefusedError
        yield  # makes it a generator, like the real provider

    for provider in (None, refused):
        monkeypatch.setattr(alert_sources, "_session", provider)
        response = await async_client.get(
            URL, params=PERIOD, headers=headers_for(owner, org.id)
        )
        assert response.status_code == 503
        # A failure gives the turn back, and the account can ask again.
        assert not taf_service._SCORING.locked()
        assert not taf_service._UNDER_WAY


async def test_a_request_that_waits_too_long_is_told_to_come_back(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sources: Sources,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    org, owner, _ = await _org(db_async)
    sources.tafs[org.id] = [IssuedTaf(DAY - timedelta(hours=2), TAF)]
    monkeypatch.setattr(taf_service, "_SCORING", asyncio.Semaphore(0))
    monkeypatch.setattr(taf_service, "SCORING_WAIT_SECONDS", 0)
    response = await async_client.get(
        URL, params=PERIOD, headers=headers_for(owner, org.id)
    )
    assert response.status_code == 503
    assert response.headers["retry-after"] == "0"
    assert len(sources.asked) == 1  # the TAFs; no report was read


async def test_ten_requests_a_minute_for_each_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession, sources: Sources
) -> None:
    org, owner, _ = await _org(db_async)
    other, other_owner, _ = await _org(db_async)
    for organisation in (org, other):
        sources.tafs[organisation.id] = [IssuedTaf(DAY - timedelta(hours=2), TAF)]

    async def ask(user: User, organisation: PlatformOrganisation) -> int:
        response = await async_client.get(
            URL, params=PERIOD, headers=headers_for(user, organisation.id)
        )
        return response.status_code

    limiter.reset()
    limiter.enabled = True
    try:
        assert [await ask(owner, org) for _ in range(11)] == [200] * 10 + [429]
        assert await ask(other_owner, other) == 200
    finally:
        limiter.enabled = False
        limiter.reset()
    assert len(sources.asked) == 22  # TAFs and reports, each time


async def _verified(db: AsyncSession, account: str) -> TafVerification:
    return await taf_service.taf_verification(
        db,
        account=account,
        organisation_id="org",
        aerodrome="TGPY",
        start=DAY.date(),
        end=DAY.date(),
        start_hour=None,
        use_groups=True,
    )


async def _tafs_scored(db: AsyncSession, account: str) -> int:
    return (await _verified(db, account)).coverage.tafs_scored


async def test_an_account_has_one_score_at_a_time(
    db_async: AsyncSession, sources: Sources, monkeypatch: pytest.MonkeyPatch
) -> None:
    sources.tafs["org"] = [IssuedTaf(DAY - timedelta(hours=2), TAF)]
    started, go_on = asyncio.Event(), asyncio.Event()

    async def held_reports(
        _aerodrome: str, _start: datetime, _stop: datetime
    ) -> list[ReportText]:
        started.set()
        await go_on.wait()
        return sources.reports

    async def end(_session: AsyncSession) -> None:
        pass

    monkeypatch.setattr(verification_sources, "_reports", held_reports)
    monkeypatch.setattr(taf_service, "end_transaction", end)
    monkeypatch.setattr(taf_service, "_SCORING", asyncio.Semaphore(1))
    running = asyncio.create_task(_tafs_scored(db_async, "one"))
    await started.wait()
    waiting = asyncio.create_task(_tafs_scored(db_async, "two"))
    await asyncio.sleep(0)
    # Neither the account whose score runs nor the one that waits may queue another.
    for account in ("one", "two"):
        with pytest.raises(ScoreUnderWay) as refused:
            await _tafs_scored(db_async, account)
        assert refused.value.status_code == 429
        assert refused.value.headers == {"Retry-After": "15"}
    go_on.set()
    assert await asyncio.gather(running, waiting) == [1, 1]
    # Once it is done the account can ask again.
    assert await _tafs_scored(db_async, "one") == 1


async def test_the_route_counts_by_account(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sources: Sources,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    org, owner, _ = await _org(db_async)
    monkeypatch.setattr(taf_service, "_UNDER_WAY", {str(owner.id)})
    response = await async_client.get(
        URL, params=PERIOD, headers=headers_for(owner, org.id)
    )
    assert response.status_code == 429
    assert "still being worked out" in response.json()["detail"]
    assert sources.asked == []


async def test_scores_are_worked_out_one_at_a_time_without_a_connection(
    db_async: AsyncSession, sources: Sources, monkeypatch: pytest.MonkeyPatch
) -> None:
    sources.tafs["org"] = [IssuedTaf(DAY - timedelta(hours=2), TAF)]
    running = most = 0
    ended: list[bool] = []

    async def slow_reports(
        _aerodrome: str, _start: datetime, _stop: datetime
    ) -> list[ReportText]:
        nonlocal running, most
        running += 1
        most = max(most, running)
        await asyncio.sleep(0)  # lets the others in, if nothing holds them back
        running -= 1
        return sources.reports

    async def end(_session: AsyncSession) -> None:
        ended.append(True)

    monkeypatch.setattr(verification_sources, "_reports", slow_reports)
    monkeypatch.setattr(taf_service, "end_transaction", end)
    monkeypatch.setattr(taf_service, "_SCORING", asyncio.Semaphore(1))

    asked = (_tafs_scored(db_async, account) for account in ("a", "b", "c"))
    assert list(await asyncio.gather(*asked)) == [1, 1, 1]
    assert most == 1
    assert len(ended) == 3


@pytest.mark.no_db_reset
async def test_the_period_is_a_month_whose_last_taf_has_ended() -> None:
    november = (date(2026, 11, 1), date(2026, 11, 30))
    december = (date(2026, 12, 1), date(2026, 12, 31))
    # The last TAF of December can run until 06Z on 2 January.
    before, after = (datetime(2027, 1, 2, h, tzinfo=UTC) for h in (5, 6))
    assert taf_service.period(None, None, now=before) == november
    assert taf_service.period(None, None, now=after) == december
    # One end of a month names the month.
    for given in ((november[0], None), (None, november[1]), november):
        assert taf_service.period(*given, now=before) == november
    assert taf_service.period(
        date(2028, 2, 1), None, now=datetime.max.replace(tzinfo=UTC)
    )[1] == date(2028, 2, 29)
    with pytest.raises(PeriodRefused):
        taf_service.period(*december, now=before)
    assert taf_service.period(*december, now=after) == december


async def test_one_start_hour_needs_enough_tafs_of_every_start_hour(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sources: Sources,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    org, owner, _ = await _org(db_async)
    sources.reports = [
        ReportText(
            at := DAY + timedelta(hours=hour),
            f"METAR TGPY {at:%d%H}00Z 10012KT 9999 FEW018 28/24 Q1013",
            issued_at=at,
        )
        for hour in range(-1, 100)
    ]
    monkeypatch.setattr(taf_service, "MIN_TAFS", 2)

    async def ask(tafs: int) -> httpx.Response:
        sources.tafs[org.id] = _six_hourly(tafs)
        return await async_client.get(
            URL, params={**PERIOD, "start_hour": 0}, headers=headers_for(owner, org.id)
        )

    # 00Z has two TAFs in both; in the first the other three have one each.
    refused = await ask(5)
    assert refused.status_code == 422
    assert "every start hour" in refused.json()["detail"]
    scored = await ask(8)
    assert scored.status_code == 200, scored.text
    assert scored.json()["coverage"]["tafs_scored"] == 2

    def hours(answer: httpx.Response) -> dict[str, float]:
        return {row["element"]: row["hours"] for row in answer.json()["icao_accuracy"]}

    assert hours(scored)["visibility"] == hours(scored)["wind_speed"] == 48
    # Without visibility from hour 42 on, the second TAF of 18Z has none behind it.
    sources.reports = [
        dataclasses.replace(r, text=r.text.replace("9999", "////"))
        if r.observed_at >= DAY + timedelta(hours=42)
        else r
        for r in sources.reports
    ]
    partly = hours(await ask(8))
    assert (partly["visibility"], partly["wind_speed"]) == (0, 48)


async def test_the_first_taf_of_a_period_is_scored_like_any_other(
    db_async: AsyncSession, sources: Sources, monkeypatch: pytest.MonkeyPatch
) -> None:
    """It needs the last report before its issue, and the changes of the evening before
    that justify its TEMPO: both lie outside the period."""

    async def end(_session: AsyncSession) -> None:
        pass

    monkeypatch.setattr(taf_service, "end_transaction", end)

    def report(hour: int, cloud: str) -> ReportText:
        at = DAY + timedelta(hours=hour)
        body = f"METAR TGPY {at:%d%H%M}Z 09010KT 9999 {cloud} 28/24 Q1013"
        return ReportText(at, body, issued_at=at)

    async def verified(ahead: int, cloud: dict[int, str]) -> TafVerification:
        at = DAY - timedelta(hours=ahead)
        body = "1000/1024 09010KT 9999 FEW018 TEMPO 1000/1002 BKN008"
        sources.tafs["org"] = [IssuedTaf(at, f"TAF TGPY {at:%d%H%M}Z {body}")]
        sources.reports = [report(h, cloud.get(h, "FEW018")) for h in range(-12, 24)]
        return await _verified(db_async, "one")

    # Issued at 19Z: only the report of 18Z is low, and it is the last one known.
    found = await verified(5, {-6: "BKN008"})
    ceiling = next(row for row in found.skill if row.element == "ceiling")
    assert (ceiling.hours, ceiling.persistence_rate) == (24, 0)
    # Issued at 15Z: the last report known is that of 14Z, ten hours before.
    found = await verified(9, {-10: "BKN008"})
    ceiling = next(row for row in found.skill if row.element == "ceiling")
    assert (ceiling.hours, ceiling.persistence_rate) == (24, 0)
    # Low from 20Z to 23Z: that justifies a TEMPO until 00:30.
    found = await verified(1, dict.fromkeys((-4, -3, -2), "BKN008"))
    tempo = next(row for row in found.tempo if row.element.value == "ceiling")
    assert (tempo.hours, tempo.justified_rate) == (2, 0.25)
    # A TAF issued long before is not a reason to read without an end.
    await verified(40, {})
    assert sources.asked[-1][1] == DAY - timedelta(hours=30)


async def test_a_cancelled_request_keeps_its_place_until_the_work_is_done(
    db_async: AsyncSession, sources: Sources, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A thread cannot be stopped: until it is done the place is taken."""
    sources.tafs["org"] = [IssuedTaf(DAY - timedelta(hours=2), TAF)]
    started, go_on = threading.Event(), threading.Event()
    real = taf_service.score_texts

    def held(*args: Any, **kwargs: Any) -> Any:
        started.set()
        assert go_on.wait(10)
        return real(*args, **kwargs)

    async def end(_session: AsyncSession) -> None:
        pass

    monkeypatch.setattr(taf_service, "score_texts", held)
    monkeypatch.setattr(taf_service, "end_transaction", end)
    monkeypatch.setattr(taf_service, "_SCORING", asyncio.Semaphore(1))
    request = asyncio.create_task(_tafs_scored(db_async, "one"))
    assert await asyncio.to_thread(started.wait, 10)
    # A second time too: a client that hangs up, then a server that stops.
    for _ in range(3):
        request.cancel()
        # Turns of the loop, not time: a released place would show within a few.
        for _ in range(50):
            await asyncio.sleep(0)
        assert "one" in taf_service._UNDER_WAY
        assert taf_service._SCORING.locked()
    go_on.set()
    with pytest.raises(asyncio.CancelledError):
        await request
    assert not taf_service._UNDER_WAY
    assert not taf_service._SCORING.locked()


@pytest.mark.no_db_reset
async def test_both_modules_register_their_source() -> None:
    run_registrations()
    assert verification_sources._tafs is taf_source.issued_tafs
    assert verification_sources._reports is report_source.reports_between


async def _store(db: AsyncSession, organisation_id: str, **changes: object) -> None:
    naive = DAY.replace(tzinfo=None)
    values: dict[str, object] = {
        "organisation_id": organisation_id,
        "message_type": "TAF",
        "aerodrome": "TGPY",
        "valid_from": naive,
        "valid_to": naive + timedelta(hours=24),
        "status": "issued",
        "drafted_by": uuid4(),
        "checked_by": uuid4(),
        "issued_by": uuid4(),
        "issued_at": naive - timedelta(hours=2),
        "issued_text": TAF,
    }
    db.add(Taf(**{**values, **changes}))
    await db.flush()


async def test_the_taf_source_gives_original_tafs_of_one_organisation(
    db_async: AsyncSession,
) -> None:
    org, _, _ = await _org(db_async)
    other, _, _ = await _org(db_async)
    naive = DAY.replace(tzinfo=None)
    # Amended later on: still the forecast that was made.
    await _store(db_async, org.id, id="taf_original", status="superseded")
    await _store(
        db_async,
        org.id,
        message_type="AMD",
        supersedes_id="taf_original",
        issued_text="TAF AMD",
    )
    await _store(
        db_async,
        org.id,
        status="draft",
        checked_by=None,
        issued_by=None,
        issued_at=None,
        issued_text=None,
    )
    await _store(db_async, org.id, aerodrome="TGPZ")
    await _store(
        db_async,
        org.id,
        valid_from=naive + timedelta(days=1),
        valid_to=naive + timedelta(days=2),
    )
    await _store(db_async, other.id)
    found = await taf_source.issued_tafs(
        db_async, org.id, "TGPY", DAY, DAY + timedelta(days=1)
    )
    assert found == [IssuedTaf(DAY - timedelta(hours=2), TAF)]


async def test_more_tafs_than_the_limit_are_refused(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    org, _, _ = await _org(db_async)
    for _ in range(2):
        await _store(db_async, org.id)
    period = (DAY, DAY + timedelta(days=1))
    monkeypatch.setattr(taf_source, "MAX_TAFS", 2)
    assert len(await taf_source.issued_tafs(db_async, org.id, "TGPY", *period)) == 2
    monkeypatch.setattr(taf_source, "MAX_TAFS", 1)
    with pytest.raises(PeriodRefused):
        await taf_source.issued_tafs(db_async, org.id, "TGPY", *period)


@pytest.fixture
async def weather(
    weather_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> AsyncGenerator[async_sessionmaker[AsyncSession]]:
    migrate(weather_engine)
    engine = create_async_engine(
        weather_engine.url.set(drivername="postgresql+asyncpg"), poolclass=NullPool
    )
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def provider() -> AsyncGenerator[AsyncSession]:
        async with sessions() as session:
            yield session

    monkeypatch.setattr(alert_sources, "_session", provider)
    yield sessions
    await engine.dispose()


async def test_the_report_source_gives_metars_and_specis_in_time_order(
    weather: async_sessionmaker[AsyncSession], monkeypatch: pytest.MonkeyPatch
) -> None:
    rows = [
        ("TGPY", "METAR", "12:00", "12:01", "METAR first"),
        ("TGPY", "METAR", "12:00", "12:09", " METAR COR second "),
        ("TGPY", "SPECI", "11:40", "11:41", "SPECI"),
        # Without its text a report says nothing, and still ends the one before it.
        ("TGPY", "METAR", "13:00", "13:01", None),
        # Entered in the same minute: the last correction is the one that counts.
        ("TGPY", "METAR", "13:30", "13:31", "METAR CCB TGPY"),
        ("TGPY", "METAR", "13:30", "13:31", "METAR COR TGPY"),
        ("TGPY", "METAR", "13:30", "13:31", "METAR TGPY"),
        # Never instead of one that has its text, though stored after it.
        ("TGPY", "METAR", "13:30", "13:40", " "),
        ("TGPY", "METAR", "14:00", "14:01", "METAR at the end"),
        ("TBPB", "METAR", "12:00", "12:01", "METAR elsewhere"),
    ]
    async with weather() as session:
        for station, kind, observed, issued, raw in rows:
            await session.execute(
                text(
                    "INSERT INTO aviation_observations (aerodrome_icao, report_type, "
                    "obs_datetime_utc, issue_datetime_utc, raw_tac, body) VALUES "
                    "(:station, :kind, :observed, :issued, :raw, '{}')"
                ),
                {
                    "station": station,
                    "kind": kind,
                    "observed": datetime.fromisoformat(f"2026-11-10T{observed}:00Z"),
                    "issued": datetime.fromisoformat(f"2026-11-10T{issued}:00Z"),
                    "raw": raw,
                },
            )
        await session.commit()
    found = await report_source.reports_between(
        "TGPY", DAY + timedelta(hours=11), DAY + timedelta(hours=14)
    )
    assert [r.text for r in found] == [
        "SPECI",
        "METAR first",
        "METAR COR second",
        "",
        "",
        "METAR TGPY",
        "METAR COR TGPY",
        "METAR CCB TGPY",
    ]
    assert found[0].observed_at == DAY + timedelta(hours=11, minutes=40)
    # When each was sent decides what a forecaster could know.
    assert [r.issued_at for r in found if r.issued_at is not None] == [
        DAY + timedelta(hours=h, minutes=m)
        for h, m in (
            (11, 41),
            (12, 1),
            (12, 9),
            (13, 1),
            (13, 40),
            *[(13, 31)] * 3,
        )
    ]
    monkeypatch.setattr(report_source, "MAX_REPORTS", 2)
    with pytest.raises(PeriodRefused):
        await report_source.reports_between("TGPY", DAY, DAY + timedelta(days=1))
