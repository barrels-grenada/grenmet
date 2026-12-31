"""What the shift handover fills in, for somebody who holds only the shift role."""

import asyncio
from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime, timedelta

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from src import shift_records
from src.aviationmet.models import AviationWarning, Taf
from src.config import settings
from src.domains import run_registrations
from src.eregister import database as register_database
from src.eregister import shift_source as register_source
from src.feature_flags import service as flags
from src.notifications.config import notification_settings
from src.shift_records import HourState, ProductState, Report, ShiftTimes
from src.utils.datetime import utc_now
from src.wxproducts import database as wx_database
from src.wxproducts import shift_source as wx_source
from tests.aviationmet.test_warning_routes import API, World, _grant, _world
from tests.test_eregister_gmspro_metar import METAR, _put
from tests.test_eregister_public import register_db as register_db
from tests.wxproducts.test_migrations import migrate

pytestmark = pytest.mark.asyncio

RECORDS = f"{API}/shift-records"
NOW = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)


@pytest.fixture
def sources(monkeypatch: pytest.MonkeyPatch) -> pytest.MonkeyPatch:
    async def products(first: date, last: date) -> list[ProductState]:
        assert (last - first).days == 3
        return [ProductState("evening", f"{last}T18:00", 2, 2)]

    async def hours(
        _session: AsyncSession, _first: date, _last: date
    ) -> list[HourState]:
        return [HourState(NOW, "recorded", "accepted")]

    async def metar() -> Report:
        return Report(NOW, "METAR TGPY 241900Z 09012KT")

    async def shifts(_session: AsyncSession) -> list[ShiftTimes]:
        return [ShiftTimes("M", "05:45", "14:00")]

    for name, source in (
        ("_products", products),
        ("_hours", hours),
        ("_metar", metar),
        ("_shifts", shifts),
    ):
        monkeypatch.setattr(shift_records, name, source)
    return monkeypatch


async def _shift_world(db: AsyncSession) -> World:
    world = await _world(db)
    await _grant(db, world.org_id, world.plain, "aviationmet-shift")
    return world


async def test_the_shift_role_alone_fills_in_every_line(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sources: pytest.MonkeyPatch,
) -> None:
    world = await _shift_world(db_async)
    sources.setattr(
        notification_settings, "NOTIFICATIONS_GMS_ORGANISATION_ID", world.org_id
    )
    start = utc_now().replace(minute=0, second=0, microsecond=0)
    signer = world.forecaster.id
    signed = {
        "drafted_by": signer,
        "checked_by": world.checker.id,
        "checked_at": start,
        "issued_by": signer,
        "issued_at": start,
    }
    for status, wording in (("issued", "TGPY AD WRNG 1"), ("draft", "SECRET DRAFT")):
        db_async.add(
            AviationWarning(
                organisation_id=world.org_id,
                kind="aerodrome",
                aerodrome="TGPY",
                phenomenon="thunderstorm",
                valid_from=start,
                valid_to=start + timedelta(hours=4),
                status=status,
                issued_text=wording,
                **(signed if status == "issued" else {"drafted_by": signer}),
            )
        )
    db_async.add(
        Taf(
            organisation_id=world.org_id,
            message_type="TAF",
            aerodrome="TGPY",
            valid_from=start,
            valid_to=start + timedelta(hours=24),
            forecast={},
            status="issued",
            issued_text="TAF TGPY",
            **signed,
        )
    )
    await db_async.commit()

    answer = await async_client.get(RECORDS, headers=world.h(world.plain))
    assert answer.status_code == 200, answer.text
    found = answer.json()
    assert found["products"][0]["published_revision"] == 2
    assert found["hours"][0]["status"] == "recorded"
    assert found["metar"]["newest"]["text"].startswith("METAR TGPY")
    assert found["shifts"] == [
        {"code": "M", "start_time": "05:45", "end_time": "14:00"}
    ]
    assert [warning["text"] for warning in found["warnings"]] == ["TGPY AD WRNG 1"]
    assert [taf["status"] for taf in found["tafs"]] == ["issued"]
    assert found["taf_issue_time"] == "undecided"
    assert found["shift_duties"] is None
    # States only: no draft text, and nobody's account.
    assert "SECRET" not in answer.text
    assert str(world.forecaster.id) not in answer.text

    for user in (world.checker, world.other_forecaster):
        shut = await async_client.get(RECORDS, headers=world.h(user))
        assert shut.status_code == 403, shut.text


@pytest.mark.usefixtures("sources")
async def test_it_is_off_in_production_until_switched_on(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _shift_world(db_async)
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    flags.clear_cache()
    try:
        for user, status in ((world.plain, 404), (world.checker, 403)):
            answer = await async_client.get(RECORDS, headers=world.h(user))
            assert answer.status_code == status, answer.text
    finally:
        flags.clear_cache()


async def test_another_organisation_gets_none_of_the_met_service_records(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sources: pytest.MonkeyPatch,
) -> None:
    del sources
    world = await _shift_world(db_async)
    found = (await async_client.get(RECORDS, headers=world.h(world.plain))).json()
    for name in ("products", "hours", "metar", "shifts"):
        assert found[name] is None
    assert found["tafs"] == found["warnings"] == []


async def test_a_source_that_does_not_answer_is_null_and_not_empty(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sources: pytest.MonkeyPatch,
) -> None:
    world = await _shift_world(db_async)
    sources.setattr(
        notification_settings, "NOTIFICATIONS_GMS_ORGANISATION_ID", world.org_id
    )
    sources.setattr(shift_records, "_products", wx_source.product_states)
    sources.setattr(wx_database, "create_session", lambda: None)
    sources.setattr(shift_records, "_hours", None)
    found = (await async_client.get(RECORDS, headers=world.h(world.plain))).json()
    assert found["products"] is None
    assert found["hours"] is None
    assert found["shifts"] is not None


async def test_slow_sources_are_read_side_by_side(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sources: pytest.MonkeyPatch,
) -> None:
    world = await _shift_world(db_async)
    sources.setattr(
        notification_settings, "NOTIFICATIONS_GMS_ORGANISATION_ID", world.org_id
    )
    # Each waits for the other two, so one after another would never answer.
    together = asyncio.Barrier(3)

    async def slow(*_args: object) -> None:
        async with asyncio.timeout(3):
            await together.wait()
        raise shift_records.Unavailable

    for name in ("_products", "_hours", "_metar"):
        sources.setattr(shift_records, name, slow)
    found = (await async_client.get(RECORDS, headers=world.h(world.plain))).json()
    assert found["products"] is found["hours"] is found["metar"] is None
    assert found["shifts"] is not None


async def test_a_source_that_cannot_even_stop_is_given_up(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(shift_records, "TIMEOUT_SECONDS", 0.05)
    end = asyncio.Event()

    async def hangs() -> None:
        try:
            await asyncio.sleep(60)  # sleep-ok: work that never ends by itself
        finally:
            # A session on a dead connection also hangs while it is closed.
            await end.wait()

    async with asyncio.timeout(3):
        with pytest.raises(shift_records.Unavailable):
            await shift_records.in_time(hangs())
    end.set()


async def test_every_module_registers_its_source() -> None:
    run_registrations()
    assert shift_records._products is wx_source.product_states
    assert shift_records._hours is register_source.hour_states
    assert shift_records._metar is register_source.newest_metar
    assert shift_records._shifts is not None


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


async def test_products_by_day_of_issue_with_the_undated_drafts(
    weather: async_sessionmaker[AsyncSession],
) -> None:
    async with weather() as session:
        for issued, published in (
            ("2026-12-10T18:00", '{"revision": 1}'),
            ("2026-12-12T18:00", None),
            ("", None),
        ):
            await session.execute(
                text(
                    "INSERT INTO authored_products (id, kind, draft, revision, published)"
                    " VALUES (gen_random_uuid(), 'evening', jsonb_build_object('values',"
                    " jsonb_build_object('issuedAt', CAST(:issued AS text))), 1,"
                    " CAST(:published AS jsonb))"
                ),
                {"issued": issued, "published": published},
            )
        await session.commit()
    found = await wx_source.product_states(date(2026, 12, 9), date(2026, 12, 11))
    assert {(row.issued_at, row.published_revision) for row in found} == {
        ("2026-12-10T18:00", 1),
        ("", None),
    }


async def test_an_old_draft_without_an_issue_time_is_left_out(
    weather: async_sessionmaker[AsyncSession],
) -> None:
    async with weather() as session:
        for kind, updated in (
            ("midday", "2026-12-08T04:00:00Z"),
            ("evening", "2026-12-08T03:59:00Z"),
        ):
            await session.execute(
                text(
                    "INSERT INTO authored_products (id, kind, draft, revision, updated_at)"
                    " VALUES (gen_random_uuid(), :kind, CAST('{\"values\": {}}' AS jsonb),"
                    " 1, CAST(CAST(:updated AS text) AS timestamptz))"
                ),
                {"kind": kind, "updated": updated},
            )
        await session.commit()
    found = await wx_source.product_states(date(2026, 12, 9), date(2026, 12, 11))
    assert [row.kind for row in found] == ["midday"]


async def test_the_published_issue_day_survives_a_draft_for_tomorrow(
    weather: async_sessionmaker[AsyncSession],
) -> None:
    async with weather() as session:
        await session.execute(
            text(
                "INSERT INTO authored_products (id, kind, draft, revision, published)"
                " VALUES (gen_random_uuid(), 'marine-forecast', "
                " CAST(:draft AS jsonb), 3, CAST(:published AS jsonb))"
            ),
            {
                "draft": '{"values":{"issuedAt":"2026-12-29T05:00"}}',
                "published": '{"values":{"issuedAt":"2026-12-28T05:00"},"revision":2}',
            },
        )
        await session.commit()
    for day in (date(2026, 12, 28), date(2026, 12, 29)):
        [row] = await wx_source.product_states(day, day)
        assert row.issued_at == "2026-12-29T05:00"
        assert row.published_issued_at == "2026-12-28T05:00"


async def test_a_register_that_is_off_says_so(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(register_database, "create_session", lambda: None)
    with pytest.raises(shift_records.Unavailable):
        await register_source.newest_metar()
    with pytest.raises(shift_records.Unavailable):
        await register_source.hour_states(db_async, NOW.date(), NOW.date())


async def test_the_register_answers_with_hours_and_the_metar(
    db_async: AsyncSession, register_db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _put(register_db, minutes_ago=30, kind="SYNOP")
    engine = register_db.bind
    monkeypatch.setattr(
        register_database, "create_session", lambda: AsyncSession(engine)
    )
    newest = await register_source.newest_metar()
    assert newest is not None
    assert newest.text == METAR.rstrip("=")
    day = (NOW - timedelta(days=1)).date()
    hours = await register_source.hour_states(db_async, day, NOW.date())
    assert "recorded" in {hour.status for hour in hours}
