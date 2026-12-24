"""A bell when a report sent without sign-in arrives (#1878)."""

import uuid
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from sqlalchemy import Text, cast, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.cases import report_alerts, report_public_router
from src.cases.hazard_models import PublicReport, ReportPlace
from src.notifications.models import Notification, OutboundEmail
from src.outbox import Outbox
from tests.cases.hazard_support import Crew, make_crew
from tests.cases.test_public_reports import good, open_place, send
from tests.cases.test_report_sorting import member

pytestmark = pytest.mark.asyncio

EVENTS = ("cases.report_arrived", "cases.reports_waiting")


@pytest.fixture(autouse=True)
def no_turnstile(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake(*_a: Any, **_k: Any) -> None:
        return None

    monkeypatch.setattr(report_public_router, "require_turnstile", fake)


def message(crew: Crew, report_id: str) -> outbox.OutboxMessage:
    return outbox.OutboxMessage(
        id=uuid.uuid4(),
        organisation_id=crew.org_id,
        topic=report_alerts.TOPIC,
        payload={"report_id": report_id},
        dedupe_key=f"cases.report:{report_id}",
        attempts=0,
    )


async def bells(db: AsyncSession, crew: Crew) -> list[Notification]:
    return list(
        (
            await db.scalars(
                select(Notification)
                .where(
                    Notification.organisation_id == crew.org_id,
                    Notification.event_key.in_(EVENTS),
                )
                .execution_options(populate_existing=True)
            )
        ).all()
    )


async def one_report(client: httpx.AsyncClient, db: AsyncSession, crew: Crew) -> str:
    code = await open_place(client, crew)
    sent = await send(client, code, good(words="Zebrafish near the fuel truck"))
    assert sent.status_code == 202, sent.text
    return str(
        (
            await db.scalars(
                select(PublicReport.id).order_by(PublicReport.created_at.desc())
            )
        ).first()
    )


async def test_the_form_writes_one_message_with_ids_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    report_id = await one_report(async_client, db_async, crew)
    rows = (
        await db_async.scalars(
            select(Outbox).where(
                Outbox.organisation_id == crew.org_id,
                Outbox.topic == report_alerts.TOPIC,
            )
        )
    ).all()
    assert [r.payload for r in rows] == [{"report_id": report_id}]
    assert [r.dedupe_key for r in rows] == [f"cases.report:{report_id}"]
    # No bell yet: the worker does that.
    assert await bells(db_async, crew) == []


async def test_those_who_may_sort_get_one_bell_and_nobody_else(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    sorter = await member(db_async, crew, "safety-report-sorter")
    reader_only = await member(db_async, crew, "safety-report-contacts")
    report_id = await one_report(async_client, db_async, crew)
    await report_alerts.report_arrived(db_async, message(crew, report_id))
    await db_async.commit()
    told = {n.recipient_user_id for n in await bells(db_async, crew)}
    assert sorter.id in told
    assert crew.owner.id in told  # owners hold every key
    assert reader_only.id not in told
    assert crew.plain.id not in told
    assert crew.reader.id not in told
    # The text says only that a report waits: no word of it, no place, no name.
    for n in await bells(db_async, crew):
        text_of = f"{n.title} {n.body} {n.link_path} {n.entity_type} {n.entity_id} {n.dedupe_key}"
        for word in ("Zebrafish", "Gate 1", "Test Person", "person@example.com"):
            assert word not in text_of
        assert n.link_path == "/cases/safety/reports"
        assert n.entity_id == report_id
    mails = await db_async.scalar(
        select(func.count())
        .select_from(OutboundEmail)
        .where(cast(OutboundEmail.props, Text).contains(report_id))
    )
    assert mails == 0
    # A repeated delivery rings once.
    before = len(await bells(db_async, crew))
    await report_alerts.report_arrived(db_async, message(crew, report_id))
    await db_async.commit()
    assert len(await bells(db_async, crew)) == before


async def test_a_report_sorted_before_the_message_is_handled_rings_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    report_id = await one_report(async_client, db_async, crew)
    await db_async.execute(
        text(
            "UPDATE cases.public_report SET status = 'closed', close_reason = 'x', "
            "sorted_by = :u, sorted_at = now() WHERE id = :i"
        ),
        {"u": crew.owner.id, "i": report_id},
    )
    await db_async.commit()
    await report_alerts.report_arrived(db_async, message(crew, report_id))
    await db_async.commit()
    assert await bells(db_async, crew) == []


async def test_nobody_who_may_sort_is_no_bell_and_no_error(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    report_id = await one_report(async_client, db_async, crew)
    await db_async.execute(
        text('UPDATE "user" SET is_active = false WHERE id = :u'),
        {"u": crew.owner.id},
    )
    await db_async.commit()
    await report_alerts.report_arrived(db_async, message(crew, report_id))
    await db_async.commit()
    assert await bells(db_async, crew) == []


async def test_after_ten_in_an_hour_one_more_waiting_and_then_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    await open_place(async_client, crew)
    place_id = (
        await db_async.scalars(
            select(ReportPlace.id).where(ReportPlace.organisation_id == crew.org_id)
        )
    ).one()
    hour = datetime(2026, 12, 20, 9, 0, tzinfo=UTC).replace(tzinfo=None)
    ids = []
    for minute in range(13):
        report = PublicReport(
            organisation_id=crew.org_id,
            programme="safety",
            place_id=place_id,
            words="Words",
            created_at=hour.replace(minute=minute),
        )
        db_async.add(report)
        await db_async.flush()
        ids.append(report.id)
    # One report of the next hour starts again.
    nxt = PublicReport(
        organisation_id=crew.org_id,
        programme="safety",
        place_id=place_id,
        words="Words",
        created_at=hour.replace(hour=10),
    )
    db_async.add(nxt)
    await db_async.flush()
    ids.append(nxt.id)
    await db_async.commit()
    for _ in range(2):  # the second round is a repeated run
        for report_id in ids:
            await report_alerts.report_arrived(db_async, message(crew, report_id))
            await db_async.commit()
    rows = await bells(db_async, crew)
    owner_rows = [n for n in rows if n.recipient_user_id == crew.owner.id]
    arrived = [n for n in owner_rows if n.event_key == "cases.report_arrived"]
    waiting = [n for n in owner_rows if n.event_key == "cases.reports_waiting"]
    assert len(arrived) == 11  # ten of the first hour, one of the next
    assert len(waiting) == 1
    assert {n.entity_id for n in arrived} == {*ids[:10], ids[13]}
    assert waiting[0].entity_id == ids[10]
