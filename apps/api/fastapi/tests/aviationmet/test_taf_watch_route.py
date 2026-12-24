"""``report_check`` on the TAF routes: the TAF in force against the newest report."""

import asyncio
import time
from datetime import datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src import aerodrome_reports
from src.aerodrome_reports import AerodromeReport
from src.aviationmet import service_taf_watch
from src.aviationmet.models import Taf
from src.utils.datetime import utc_now
from tests.aviationmet.test_taf import TAFS
from tests.aviationmet.test_taf_in_force import CASES, _store, _utc
from tests.aviationmet.test_warning_routes import World, _world

pytestmark = pytest.mark.asyncio

FAIR = "09012KT 9999 FEW018 28/24 Q1013="


class Reports:
    """The report lookup, and what it was asked."""

    def __init__(self) -> None:
        self.found: AerodromeReport | None = None
        self.fails = False
        self.hangs = False
        #: Lets a lookup that was given up close its session.
        self.closes = asyncio.Event()
        self.asked: list[str] = []

    async def nearest(self, station: str, at: datetime) -> AerodromeReport | None:
        assert at.tzinfo is None
        self.asked.append(station)
        if self.fails:
            raise RuntimeError("weather database")
        if self.hangs:
            try:
                await asyncio.Event().wait()
            finally:
                # Closing the session of a stalled line takes its time as well.
                await self.closes.wait()
        return self.found

    def give(self, body: str, *, minutes_ago: int = 5) -> None:
        at = utc_now() - timedelta(minutes=minutes_ago)
        self.found = AerodromeReport("TGPY", at, f"METAR TGPY {at:%d%H%M}Z {body}")


@pytest.fixture
def reports(monkeypatch: pytest.MonkeyPatch) -> Reports:
    lookup = Reports()
    monkeypatch.setattr(aerodrome_reports, "nearest", lookup.nearest)
    return lookup


async def _taf(
    db: AsyncSession,
    world: World,
    *,
    began_hours_ago: int,
    status: str = "issued",
    body: str = "09012KT 9999 FEW018",
) -> str:
    start = utc_now().replace(minute=0, second=0, microsecond=0) - timedelta(
        hours=began_hours_ago
    )
    end = start + timedelta(hours=24)
    issued = start - timedelta(hours=2)
    signed = status != "draft"
    taf = Taf(
        organisation_id=world.org_id,
        message_type="TAF",
        aerodrome="TGPY",
        valid_from=start,
        valid_to=end,
        forecast={},
        status=status,
        drafted_by=world.forecaster.id,
        checked_by=world.checker.id if signed else None,
        checked_at=issued if signed else None,
        issued_by=world.forecaster.id if signed else None,
        issued_at=issued if signed else None,
        issued_text=(f"TAF TGPY {issued:%d%H%M}Z {start:%d%H}/{end:%d%H} {body}="),
    )
    db.add(taf)
    await db.commit()
    return str(taf.id)


async def _read(client: httpx.AsyncClient, world: World, taf_id: str) -> dict | None:
    shown = await client.get(f"{TAFS}/{taf_id}", headers=world.h(world.forecaster))
    assert shown.status_code == 200, shown.text
    check: dict | None = shown.json()["report_check"]
    return check


async def test_the_taf_in_force_is_compared_and_no_other(
    async_client: httpx.AsyncClient, db_async: AsyncSession, reports: Reports
) -> None:
    world = await _world(db_async)
    older = await _taf(db_async, world, began_hours_ago=9)
    current = await _taf(db_async, world, began_hours_ago=3)
    ahead = await _taf(db_async, world, began_hours_ago=-3)
    reports.give("09012KT 3000 SHRA BKN009 24/23 Q1013=")
    listed = await async_client.get(
        TAFS, headers=world.h(world.forecaster), params={"status": "issued"}
    )
    assert listed.status_code == 200, listed.text
    checks = {t["id"]: t["report_check"] for t in listed.json()["data"]}
    assert checks[older] is None
    assert checks[ahead] is None
    assert reports.found is not None
    assert checks[current]["report"] == reports.found.text
    assert checks[current]["differences"] == [
        {
            "element": "visibility",
            "forecast": "10 km or more",
            "observed": "3000 m",
        },
        {
            "element": "weather",
            "forecast": "no significant weather",
            "observed": "moderate precipitation",
        },
        {
            "element": "cloud",
            "forecast": "no BKN or OVC",
            "observed": "BKN or OVC at 900 ft",
        },
    ]
    # One lookup for the page, and the single read says the same.
    assert reports.asked == ["TGPY"]
    assert await _read(async_client, world, current) == checks[current]
    assert await _read(async_client, world, older) is None


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
async def test_the_shared_rule_decides_which_taf_is_compared(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    reports: Reports,
    case: dict[str, Any],
) -> None:
    """The table the desk, GMS Pro and the public page are tested with as well."""
    world = await _world(db_async)
    await _store(db_async, world, case, shift=utc_now() - _utc(case["now"]))
    listed = await async_client.get(
        TAFS, headers=world.h(world.forecaster), params={"status": "issued"}
    )
    assert listed.status_code == 200, listed.text
    rows = listed.json()["data"]
    assert len(rows) == sum(status == "issued" for _, _, status, *_ in case["tafs"])
    compared = [t["id"] for t in rows if t["report_check"] is not None]
    assert compared == ([case["in_force"]] if case["in_force"] else [])
    assert reports.asked == ["TGPY"] * len(compared)


async def test_agreement_no_report_and_a_report_from_before_the_taf(
    async_client: httpx.AsyncClient, db_async: AsyncSession, reports: Reports
) -> None:
    world = await _world(db_async)
    current = await _taf(db_async, world, began_hours_ago=0)
    nothing = {
        "report": None,
        "observed_at": None,
        "differences": [],
        "not_compared": [],
    }
    assert await _read(async_client, world, current) == nothing
    reports.give("09040KT 0300 FG VV001 24/23 Q1013=", minutes_ago=75)
    assert await _read(async_client, world, current) == nothing
    reports.give(FAIR, minutes_ago=0)
    agreed = await _read(async_client, world, current)
    assert agreed is not None
    assert agreed["report"].endswith(FAIR)
    assert agreed["differences"] == []
    assert agreed["not_compared"] == []


ALL = ["wind", "visibility", "weather", "cloud"]


async def test_a_report_that_says_nothing_is_not_agreement(
    async_client: httpx.AsyncClient, db_async: AsyncSession, reports: Reports
) -> None:
    world = await _world(db_async)
    current = await _taf(db_async, world, began_hours_ago=3)
    for body, left in (
        ("NIL=", ALL),
        ("09012KT //// // FEW018=", ["visibility", "weather"]),
    ):
        reports.give(body)
        check = await _read(async_client, world, current)
        assert check is not None
        assert check["report"].endswith(body)
        assert check["differences"] == []
        assert check["not_compared"] == left


async def test_a_taf_that_cannot_be_read_still_shows_the_report(
    async_client: httpx.AsyncClient, db_async: AsyncSession, reports: Reports
) -> None:
    """The desk takes ``RA NSW`` with a finding; the reader refuses it."""
    world = await _world(db_async)
    current = await _taf(
        db_async, world, began_hours_ago=3, body="09012KT 9999 RA NSW FEW018"
    )
    reports.give(FAIR)
    check = await _read(async_client, world, current)
    assert check is not None
    assert check["report"].endswith(FAIR)
    assert check["not_compared"] == ALL


async def test_a_database_that_never_answers_does_not_hold_the_taf_up(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    reports: Reports,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(service_taf_watch, "PATIENCE", 0.2)
    world = await _world(db_async)
    current = await _taf(db_async, world, began_hours_ago=3)
    reports.hangs = True
    began = time.monotonic()
    check = await _read(async_client, world, current)
    assert time.monotonic() - began < 2
    [left] = service_taf_watch._given_up
    reports.closes.set()
    await asyncio.wait({left})
    assert not service_taf_watch._given_up
    assert check is not None
    assert check["report"] is None


async def test_weather_the_desk_accepts_is_compared(
    async_client: httpx.AsyncClient, db_async: AsyncSession, reports: Reports
) -> None:
    """``RADZ`` has no IWXXM code, and is a valid TAF all the same."""
    world = await _world(db_async)
    current = await _taf(
        db_async, world, began_hours_ago=3, body="09012KT 5000 RADZ BKN012"
    )
    reports.give(FAIR)
    check = await _read(async_client, world, current)
    assert check is not None
    assert check["report"].endswith(FAIR)
    assert [d["element"] for d in check["differences"]]


async def test_a_fault_never_hides_the_taf(
    async_client: httpx.AsyncClient, db_async: AsyncSession, reports: Reports
) -> None:
    world = await _world(db_async)
    current = await _taf(db_async, world, began_hours_ago=3)
    reports.fails = True
    check = await _read(async_client, world, current)
    assert check is not None
    assert check["report"] is None


async def test_a_cancelled_taf_leaves_nothing_in_force(
    async_client: httpx.AsyncClient, db_async: AsyncSession, reports: Reports
) -> None:
    world = await _world(db_async)
    older = await _taf(db_async, world, began_hours_ago=9)
    gone = await _taf(db_async, world, began_hours_ago=3)
    reports.give(FAIR)
    assert await _read(async_client, world, gone) is not None
    cancelled = await async_client.post(
        f"{TAFS}/{gone}/cancel",
        headers=world.h(world.forecaster),
        json={"reason": "Aerodrome closed"},
    )
    assert cancelled.status_code == 201, cancelled.text
    for taf_id in (older, gone, cancelled.json()["id"]):
        assert await _read(async_client, world, taf_id) is None
    assert len(reports.asked) == 1


async def test_the_taf_of_another_organisation_replaces_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession, reports: Reports
) -> None:
    world, other = await _world(db_async), await _world(db_async)
    ours = await _taf(db_async, world, began_hours_ago=9)
    await _taf(db_async, other, began_hours_ago=3)
    reports.give(FAIR)
    assert await _read(async_client, world, ours) is not None


async def test_drafts_ask_for_no_report(
    async_client: httpx.AsyncClient, db_async: AsyncSession, reports: Reports
) -> None:
    world = await _world(db_async)
    draft = await _taf(db_async, world, began_hours_ago=3, status="draft")
    assert await _read(async_client, world, draft) is None
    assert reports.asked == []
