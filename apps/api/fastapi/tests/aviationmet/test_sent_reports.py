"""What left the office: looked up outside, and recorded by hand."""

import asyncio
import json
from collections.abc import AsyncIterator
from datetime import datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from src.aviationmet import jobs, report_lookup, service_sent
from src.aviationmet.config import aviationmet_settings
from src.aviationmet.models import FoundReport, ReportKind, ReportLookup, SentReport
from src.config import settings
from src.feature_flags import service as flags
from src.notifications import gms
from src.notifications.config import notification_settings
from src.utils.datetime import utc_now
from tests.aviationmet.test_warning_routes import API, World, _grant, _world

pytestmark = pytest.mark.asyncio

SENT = f"{API}/sent-reports"
at = datetime.fromisoformat
NOW = at("2026-12-24T16:06")
METAR = "METAR TGPY 241600Z 09012KT 9999 FEW018 29/23 Q1014 NOSIG"
TAF = "TAF TGPY 241552Z 2418/2518 09012KT 9999 FEW018"


def _hour(back: int = 1) -> datetime:
    now = utc_now().replace(minute=0, second=0, microsecond=0)
    return now - timedelta(hours=back)


def _body(back: int = 1, minutes: int = 3, **changes: Any) -> dict[str, Any]:
    hour = _hour(back)
    return {
        "kind": "METAR",
        "for_at": f"{hour.isoformat()}Z",
        "sent_at": f"{(hour + timedelta(minutes=minutes)).isoformat()}Z",
        "replaces_id": None,
        **changes,
    }


@pytest.fixture
async def world(db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> World:
    made = await _world(db_async)
    await _grant(db_async, made.org_id, made.plain, "aviationmet-shift")
    monkeypatch.setattr(
        notification_settings, "NOTIFICATIONS_GMS_ORGANISATION_ID", made.org_id
    )
    return made


#: What the site always has: reports of others, or of ours that were not sent.
QUIET_METAR = [{"rawOb": "METAR TGPY 241400Z NIL"}]
QUIET_TAF = [{"rawTAF": "TAF TGPY 241000Z 2412/2512 CNL"}]


def _site(metar: object, taf: object) -> httpx.AsyncClient:
    """The public site: a payload, or a status to answer with."""

    def answer(request: httpx.Request) -> httpx.Response:
        assert request.url.params["ids"] == "TGPY"
        found = metar if request.url.path.endswith("/metar") else taf
        if isinstance(found, int):
            return httpx.Response(found)
        if isinstance(found, bytes):
            return httpx.Response(200, content=found)
        return httpx.Response(200, content=json.dumps(found))

    return httpx.AsyncClient(transport=httpx.MockTransport(answer))


async def test_an_entry_is_corrected_by_a_newer_one(
    async_client: httpx.AsyncClient, world: World
) -> None:
    headers = world.h(world.plain)
    first = await async_client.post(SENT, headers=headers, json=_body())
    assert first.status_code == 201, first.text
    assert first.json()["channel"] == "edis"

    # Somebody who did not see it is told, and does not write over it.
    blind = await async_client.post(SENT, headers=headers, json=_body(minutes=5))
    assert blind.status_code == 409, blind.text

    taken_back = _body(sent_at=None, replaces_id=first.json()["id"])
    second = await async_client.post(SENT, headers=headers, json=taken_back)
    assert second.status_code == 201, second.text
    again = await async_client.post(SENT, headers=headers, json=taken_back)
    assert again.status_code == 409, again.text

    page = (await async_client.get(SENT, headers=headers)).json()
    assert page["can_record"] is True
    assert [entry["sent_at"] is None for entry in page["sent"]] == [False, True]
    assert page["sent"][1]["replaces_id"] == first.json()["id"]


async def test_each_channel_has_its_own_entries(
    async_client: httpx.AsyncClient, world: World
) -> None:
    for channel in ("edis", "atc"):
        made = await async_client.post(
            SENT, headers=world.h(world.plain), json=_body(channel=channel)
        )
        assert made.status_code == 201, made.text


@pytest.mark.parametrize(
    "changes",
    [
        {"sent_at": None},
        {"sent_at": "2999-01-01T00:00:00Z"},
        {"for_at": "2020-01-01T00:00:00Z"},
        {"for_at": "2020-01-01T00:20:00Z"},
        {"for_at": f"{(_hour(-3)).isoformat()}Z"},
        {"sent_at": f"{_hour(2).isoformat()}Z"},
    ],
)
async def test_what_cannot_be_true_is_refused(
    async_client: httpx.AsyncClient, world: World, changes: dict[str, Any]
) -> None:
    answer = await async_client.post(
        SENT, headers=world.h(world.plain), json=_body(**changes)
    )
    assert answer.status_code == 422, answer.text


async def test_a_taf_is_sent_before_it_starts(
    async_client: httpx.AsyncClient, world: World
) -> None:
    body = _body(kind="TAF", for_at=f"{_hour(-2).isoformat()}Z")
    answer = await async_client.post(SENT, headers=world.h(world.plain), json=body)
    assert answer.status_code == 201, answer.text


async def test_who_may_read_and_record(
    async_client: httpx.AsyncClient, world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    for user in (world.forecaster, world.checker):
        assert (await async_client.get(SENT, headers=world.h(user))).status_code == 403
        made = await async_client.post(SENT, headers=world.h(user), json=_body())
        assert made.status_code == 403

    # The same roles in an organisation that is not the Met Service.
    monkeypatch.setattr(
        notification_settings, "NOTIFICATIONS_GMS_ORGANISATION_ID", "another"
    )
    headers = world.h(world.plain)
    page = (await async_client.get(SENT, headers=headers)).json()
    assert page["found"] == page["sent"] == []
    made = await async_client.post(SENT, headers=headers, json=_body())
    assert made.status_code == 409


async def test_the_database_keeps_every_entry(
    async_client: httpx.AsyncClient, db_async: AsyncSession, world: World
) -> None:
    made = await async_client.post(SENT, headers=world.h(world.plain), json=_body())
    assert made.status_code == 201
    for statement in (
        "DELETE FROM aviationmet.sent_report",
        "UPDATE aviationmet.sent_report SET sent_at = now()",
        "UPDATE aviationmet.sent_report SET created_by = NULL",
    ):
        with pytest.raises(DBAPIError):
            await db_async.execute(text(statement))
        await db_async.rollback()


async def test_the_name_goes_after_two_years(
    db_async: AsyncSession, world: World
) -> None:
    long_ago = utc_now() - timedelta(days=800)
    entry = SentReport(
        organisation_id=world.org_id,
        aerodrome="TGPY",
        kind="METAR",
        for_at=long_ago,
        channel="edis",
        sent_at=long_ago,
        created_by=world.plain.id,
        names_until=utc_now() - timedelta(days=1),
    )
    db_async.add(entry)
    await db_async.commit()
    assert await jobs.remove_handover_names({}) >= 1
    await db_async.refresh(entry)
    assert entry.created_by is None
    assert entry.sent_at is not None


async def test_the_lookup_keeps_each_report_once(db_async: AsyncSession) -> None:
    metars = [
        {"rawOb": METAR, "metarType": "METAR", "receiptTime": "2026-12-24T16:04:11Z"},
        {"rawOb": "SPECI TGPY 241523Z 09025G40KT 3000 TSRA BKN012CB 25/23 Q1013"},
        {"rawOb": "METAR TGPZ 241600Z 09012KT 9999 29/23 Q1014"},
        {"rawOb": "METAR TGPY 241400Z NIL"},
        {"rawOb": 7},
        "not a report",
    ]
    tafs = [{"rawTAF": TAF}, {"rawTAF": "TAF AMD TGPY 241700Z 2418/2518 CNL"}]
    for expected in (3, 0):
        new = await report_lookup.run(db_async, now=NOW, client=_site(metars, tafs))
        await db_async.commit()
        assert new == expected
    rows = (await db_async.scalars(select(FoundReport))).all()
    assert {(row.kind, row.for_at, row.received_at) for row in rows} == {
        ("METAR", at("2026-12-24T16:00"), at("2026-12-24T16:04:11")),
        ("SPECI", at("2026-12-24T15:23"), None),
        ("TAF", at("2026-12-24T18:00"), None),
    }
    # A corrected report has another text and is kept beside the first.
    corrected = [{"rawOb": METAR.replace("METAR", "METAR COR").replace("29/", "28/")}]
    assert (
        await report_lookup.run(db_async, now=NOW, client=_site(corrected, tafs)) == 1
    )
    await db_async.commit()
    with pytest.raises(DBAPIError):
        await db_async.execute(update(FoundReport).values(text="changed"))
    await db_async.rollback()


@pytest.mark.parametrize(
    "answer",
    [
        500,
        302,
        # Nothing at all: reports go out every hour.
        204,
        [],
        b"<html>",
        b'{"error": 1}',
        b"[" * 100_000,
        # A renamed field must not make every report late.
        [{"raw_ob": METAR}],
    ],
)
async def test_no_answer_is_not_an_answer(
    db_async: AsyncSession, answer: object
) -> None:
    later = NOW + timedelta(minutes=10)
    await report_lookup.run(db_async, now=NOW, client=_site(QUIET_METAR, QUIET_TAF))
    await report_lookup.run(db_async, now=later, client=_site(answer, QUIET_TAF))
    await db_async.commit()
    rows = (await db_async.scalars(select(ReportLookup))).all()
    assert {row.list: row.answered_at for row in rows} == {"metar": NOW, "taf": later}


async def test_a_report_that_cannot_be_read_is_logged_and_the_others_count(
    db_async: AsyncSession, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level("INFO", logger=report_lookup.logger.name)
    broken = [{"rawOb": METAR}, {"rawOb": "METAR TGPY 2415Z 09012KT"}]
    nil = [{"rawTAF": TAF}, {"rawTAF": "TAF AMD TGPY 241700Z 2418/2518 CNL"}]
    assert await report_lookup.run(db_async, now=NOW, client=_site(broken, nil)) == 2
    await db_async.commit()
    rows = (await db_async.scalars(select(ReportLookup))).all()
    assert {row.list: row.answered_at for row in rows} == {"metar": NOW, "taf": NOW}
    # A cancelled or missing report is no fault, so only the first list says anything.
    assert [r.getMessage() for r in caplog.records if "could not read" in r.msg] == [
        "aviationmet report lookup could not read 1 of 2 reports in the metar list"
    ]


async def test_an_answer_that_never_ends_is_given_up(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    class Drip(httpx.AsyncByteStream):
        async def __aiter__(self) -> AsyncIterator[bytes]:
            while True:
                yield b" "
                await asyncio.sleep(0.01)  # sleep-ok: a slow drip

    monkeypatch.setattr(report_lookup, "TOTAL_SECONDS", 0.05)
    client = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, stream=Drip()))
    )
    assert await report_lookup.run(db_async, now=NOW, client=client) == 0
    assert (await db_async.scalars(select(ReportLookup))).all() == []


async def test_a_silence_ends_the_time_that_was_watched(
    db_async: AsyncSession,
) -> None:
    # A missed run can hide a TAF.
    for minutes in (0, 10, 70, 80):
        now = NOW + timedelta(minutes=minutes)
        await report_lookup.run(db_async, now=now, client=_site(QUIET_METAR, QUIET_TAF))
        await db_async.commit()
    rows = await db_async.execute(
        select(ReportLookup.answered_since, ReportLookup.answered_at)
        .where(ReportLookup.list == "taf")
        .order_by(ReportLookup.answered_since)
    )
    assert [
        ((first - NOW).total_seconds() / 60, (last - NOW).total_seconds() / 60)
        for first, last in rows
    ] == [(0, 10), (70, 80)]


async def test_one_missed_poll_leaves_a_gap_only_in_the_taf_coverage(
    db_async: AsyncSession,
) -> None:
    for minutes in (0, 20):
        await report_lookup.run(
            db_async,
            now=NOW + timedelta(minutes=minutes),
            client=_site(QUIET_METAR, QUIET_TAF),
        )
        await db_async.commit()
    rows = (await db_async.scalars(select(ReportLookup))).all()
    assert sorted((row.list, row.answered_since) for row in rows) == [
        ("metar", NOW),
        ("taf", NOW),
        ("taf", NOW + timedelta(minutes=20)),
    ]


async def test_the_report_that_arrived_first_comes_first(
    db_async: AsyncSession,
) -> None:
    now = utc_now().replace(minute=0, second=0, microsecond=0)
    # Found in one run, so only the time of arrival tells them apart.
    for minute in (40, 4, 20):
        db_async.add(
            FoundReport(
                aerodrome="TGPY",
                kind="METAR",
                for_at=now - timedelta(hours=1),
                text=f"METAR {minute}",
                received_at=now - timedelta(minutes=60 - minute),
                found_at=now,
            )
        )
    await db_async.flush()
    shown = await service_sent.shift_reports(
        db_async, organisation_id=gms.organisation_id()
    )
    assert [one.text for one in shown.found] == ["METAR 4", "METAR 20", "METAR 40"]


async def test_an_original_without_a_time_of_arrival_stays_before_its_correction(
    db_async: AsyncSession,
) -> None:
    now = utc_now().replace(minute=0, second=0, microsecond=0)
    for name, received_at, found_at in (
        ("correction", now - timedelta(minutes=20), now - timedelta(minutes=10)),
        ("original", None, now - timedelta(minutes=50)),
    ):
        db_async.add(
            FoundReport(
                aerodrome="TGPY",
                kind="METAR",
                for_at=now - timedelta(hours=1),
                text=name,
                received_at=received_at,
                found_at=found_at,
            )
        )
    await db_async.flush()
    shown = await service_sent.shift_reports(
        db_async, organisation_id=gms.organisation_id()
    )
    assert [one.text for one in shown.found] == ["original", "correction"]


async def test_the_lookup_can_be_turned_off(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        aviationmet_settings, "AVIATIONMET_REPORT_LOOKUP_ENABLED", False
    )
    assert await report_lookup.run(db_async, now=NOW, client=_site(500, 500)) == 0


async def test_it_is_off_in_production_until_switched_on(
    async_client: httpx.AsyncClient, world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def asked(*_args: object, **_kwargs: object) -> int:
        raise AssertionError("The site was asked while the page is off")

    monkeypatch.setattr(report_lookup, "run", asked)
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    flags.clear_cache()
    try:
        for user, status in ((world.plain, 404), (world.checker, 403)):
            listed = await async_client.get(SENT, headers=world.h(user))
            made = await async_client.post(SENT, headers=world.h(user), json=_body())
            assert (listed.status_code, made.status_code) == (status, status)
        assert await jobs.look_for_reports({}) == 0
    finally:
        flags.clear_cache()


async def test_an_answer_in_the_form_of_the_site_is_read() -> None:
    """Every field that the site gives, with made-up reports."""
    now = at("2027-03-10T17:44")
    metar, speci = (
        report_lookup.read("metar", item, now)
        for item in (
            {
                "receiptTime": "2027-03-10T17:05:12.300Z",
                "obsTime": 1804698000,
                "reportTime": "2027-03-10T17:00:00.000Z",
                "metarType": "METAR",
                "rawOb": "METAR TGPY 101700Z 09012KT 9999 FEW018 29/22 Q1015 NOSIG",
            },
            {
                "receiptTime": "2027-03-10T12:41:30.100Z",
                "obsTime": 1804681800,
                "reportTime": "2027-03-10T12:30:00.000Z",
                "metarType": "SPECI",
                "rawOb": (
                    "SPECI TGPY 101230Z 08014KT 6000 SHRA SCT015 BKN030 26/24 Q1016 "
                    "NOSIG RMK VCSH"
                ),
            },
        )
    )
    taf = report_lookup.read(
        "taf",
        {
            "dbPopTime": "2027-03-10T16:07:15.200Z",
            "bulletinTime": "2027-03-10T16:00:00.000Z",
            "issueTime": "2027-03-10T16:00:00.000Z",
            "validTimeFrom": 1804701600,
            "validTimeTo": 1804788000,
            "mostRecent": 1,
            "prior": 1,
            "rawTAF": (
                "TAF TGPY 101600Z 1018/1118 08012KT 9999 FEW018 SCT040 "
                "BECMG 1100/ 1102 10008KT FEW020 "
            ),
        },
        now,
    )
    assert metar is not None
    assert speci is not None
    assert taf is not None
    assert [(one.kind, one.for_at, one.received_at) for one in (metar, speci, taf)] == [
        ("METAR", at("2027-03-10T17:00"), at("2027-03-10T17:05:12")),
        ("SPECI", at("2027-03-10T12:30"), at("2027-03-10T12:41:30")),
        ("TAF", at("2027-03-10T18:00"), at("2027-03-10T16:07:15")),
    ]
    # The site could not decode the change of this one.
    assert report_lookup.unreadable("TAF", taf.text) == "1100/ 1102"


@pytest.mark.parametrize(
    ("raw", "broken"),
    [
        ("2418/2518 12010KT 9999 FEW020 BECMG 2500/2502 09010KT", None),
        ("2418/2518 12010KT 9999 PROB30 TEMPO 2500/2502 3000 TSRA", None),
        ("2418/2518 12010KT 9999 PROB40 2500/2502 3000 RA", None),
        ("2418/ 2518 12010KT 9999 FEW020", "2418/ 2518"),
        ("2418/2518 12010KT TEMPO 2500 /2502 4000", "2500 /2502"),
        ("2418/2518 12010KT TEMPO 2500/02 4000 SHRA", "TEMPO 2500/02 4000"),
        ("2418/2518 12010KT BECMG", "BECMG"),
        ("2418/2518 12010KT 9999 RMK NO TEMPO EXPECTED", None),
    ],
)
async def test_what_others_cannot_read(raw: str, broken: str | None) -> None:
    text = f"TAF TGPY 241600Z {raw}"
    assert report_lookup.read("taf", {"rawTAF": text}, NOW) is not None
    assert report_lookup.unreadable("TAF", text) == broken
    assert report_lookup.unreadable("METAR", text) is None


@pytest.mark.parametrize(
    ("raw", "now", "for_at"),
    [
        # A new month, a new year, and midnight written as hour 24.
        ("TAF TGPY 312200Z 0100/0200 VRB03KT", "2026-12-31T22:00", "2027-01-01T00:00"),
        ("TAF TGPY 312200Z 3124/0124 VRB03KT", "2026-12-31T22:00", "2027-01-01T00:00"),
        ("TAF TGPY 280400Z 2806/2906 VRB03KT", "2027-03-01T01:00", "2027-02-28T06:00"),
        # An amendment may start later, and ends with the TAF that it amends.
        (
            "TAF AMD TGPY 241900Z 2419/2518 VRB03KT",
            "2026-12-24T19:00",
            "2026-12-24T18:00",
        ),
        (
            "TAF AMD TGPY 250100Z 2501/2524 VRB03KT",
            "2026-12-25T01:00",
            "2026-12-25T00:00",
        ),
        (
            "TAF COR TGPY 241552Z 2418/2518 VRB03KT=",
            "2026-12-24T16:00",
            "2026-12-24T18:00",
        ),
    ],
)
async def test_which_taf_it_is(raw: str, now: str, for_at: str) -> None:
    found = report_lookup.read("taf", {"rawTAF": raw}, at(now))
    assert found is not None
    assert found.for_at == at(for_at)


async def test_a_metar_belongs_to_its_hour() -> None:
    for minute in ("1155", "1200", "1204"):
        found = report_lookup.read("metar", {"rawOb": f"TGPY 24{minute}Z 09012KT"}, NOW)
        assert found is not None
        assert (found.kind, found.for_at.hour) == (ReportKind.METAR, 12)
