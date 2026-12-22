"""The TAF verification route and the two sources it reads (#4102)."""

import asyncio
from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime, timedelta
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
from src.exceptions import AppValidationError
from src.forecast_verification import taf_service
from src.organisations.models import MembershipRole, PlatformOrganisation
from src.rate_limit import limiter
from src.verification_sources import IssuedTaf, ReportText
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org
from tests.wxproducts.test_migrations import migrate

pytestmark = pytest.mark.asyncio

URL = "/api/v1/forecast-verification/org/tafs"
DAY = datetime(2026, 12, 10, tzinfo=UTC)
PERIOD = {"start": "2026-12-10", "end": "2026-12-10"}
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
        return self.reports


@pytest.fixture
def sources(monkeypatch: pytest.MonkeyPatch) -> Sources:
    fake = Sources()
    fake.reports = [
        ReportText(
            at := DAY + timedelta(hours=hour),
            f"METAR TGPY {at:%d%H}00Z 10012KT {'5000 SHRA' if hour == 7 else '9999'} "
            "FEW018 28/24 Q1013 NOSIG",
        )
        for hour in range(-1, 26)
    ]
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
        ReportText(outside, "METAR TGPY ????"),
        ReportText(
            outside, "METAR TGPY 092200Z AUTO /////KT //// // ////// //// Q////"
        ),
    ]
    response = await async_client.get(
        URL, params=PERIOD, headers=headers_for(owner, org.id)
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["aerodrome"], body["start"], body["end"]) == (
        "TGPY",
        "2026-12-10",
        "2026-12-10",
    )
    assert body["coverage"] == {
        "tafs_expected": 4,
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
    assert sources.asked == [
        ("TGPY", DAY, DAY + timedelta(days=1)),
        ("TGPY", DAY - timedelta(hours=3), DAY + timedelta(hours=57)),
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
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["coverage"]["tafs_scored"] == 0
    assert body["coverage"]["observed_rate"] is None
    assert body["overall"]["ceiling"]["correct_rate"] is None
    assert body["overall"]["wind"] == {"hours": 0.0, "hit_rate": None}


async def test_the_filters(
    async_client: httpx.AsyncClient, db_async: AsyncSession, sources: Sources
) -> None:
    org, owner, _ = await _org(db_async)
    sources.tafs[org.id] = [IssuedTaf(DAY - timedelta(hours=2), TAF)]
    headers = headers_for(owner, org.id)
    six = await async_client.get(
        URL, params={**PERIOD, "start_hour": 6}, headers=headers
    )
    assert six.json()["coverage"]["tafs_expected"] == 1
    assert six.json()["coverage"]["tafs_scored"] == 0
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
        {"start": "2026-12-10", "end": "2026-12-09"},
        {"start": "2026-01-01", "end": "2026-12-09"},
        {"start": "0001-01-01", "end": "0001-01-02"},
        {"start": "9999-12-30", "end": "9999-12-31"},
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
        # A failure gives the turn back.
        assert not taf_service._SCORING.locked()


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
    assert len(sources.asked) == 11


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

    async def ask() -> int:
        found = await taf_service.taf_verification(
            db_async,
            organisation_id="org",
            aerodrome="TGPY",
            start=DAY.date(),
            end=DAY.date(),
            start_hour=None,
            use_groups=True,
        )
        return found.coverage.tafs_scored

    assert list(await asyncio.gather(ask(), ask(), ask())) == [1, 1, 1]
    assert most == 1
    assert len(ended) == 3


@pytest.mark.no_db_reset
async def test_the_period_defaults_to_the_last_thirty_days_that_are_over() -> None:
    today = date(2026, 12, 22)
    assert taf_service.period(None, None, today=today) == (
        date(2026, 11, 22),
        date(2026, 12, 21),
    )
    longest = date(2026, 12, 21) - timedelta(days=taf_service.MAX_DAYS - 1)
    assert taf_service.period(longest, None, today=today)[0] == longest
    with pytest.raises(AppValidationError):
        taf_service.period(longest - timedelta(days=1), None, today=today)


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
    with pytest.raises(AppValidationError):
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
        ("TGPY", "METAR", "13:00", "13:01", None),
        # Entered in the same minute: the correction is still the one that counts.
        ("TGPY", "METAR", "13:30", "13:31", "METAR COR TGPY"),
        ("TGPY", "METAR", "13:30", "13:31", "METAR TGPY"),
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
                    "observed": datetime.fromisoformat(f"2026-12-10T{observed}:00Z"),
                    "issued": datetime.fromisoformat(f"2026-12-10T{issued}:00Z"),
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
        "METAR TGPY",
        "METAR COR TGPY",
    ]
    assert found[0].observed_at == DAY + timedelta(hours=11, minutes=40)
    monkeypatch.setattr(report_source, "MAX_REPORTS", 2)
    with pytest.raises(AppValidationError):
        await report_source.reports_between("TGPY", DAY, DAY + timedelta(days=1))
