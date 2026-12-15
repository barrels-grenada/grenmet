"""Organisation analytics (#3997, ADR-0075 slice 1): rollup, dashboard, export, switch."""

import uuid
from datetime import date, datetime, time, timedelta

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.analytics import service, sources
from src.analytics.models import DailyCount
from src.audit.models import AuditEntry
from src.bookings.analytics_source import events_per_organisation
from src.bookings.models import Booking, BookingEvent
from src.organisations.models import MembershipRole
from src.utils.datetime import utc_now
from tests.bookings.email_code_helpers import book_known
from tests.bookings.test_public_bookings import _book, _slots, _studio
from tests.bookings.test_staff_reschedule import _move
from tests.bookings.test_studio import _booked
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

API = "/api/v1/analytics/org"
DAY = date(2026, 12, 10)
PUBLIC = "/api/v1/bookings/public/bookings"

pytestmark = pytest.mark.asyncio


def _rows(org: str, count: int, *, event: str = "booking_confirmed"):
    return [
        sources.CountRow(organisation_id=org, app="bookings", event=event, count=count)
    ]


async def _org(db: AsyncSession, *, apps=("analytics",)):
    owner = await make_user(db)
    admin = await make_user(db)
    member = await make_user(db)
    org = await make_org(
        db,
        f"Shop {uuid.uuid4().hex[:6]}",
        members=(
            (owner, MembershipRole.OWNER),
            (admin, MembershipRole.ADMIN),
            (member, MembershipRole.MEMBER),
        ),
        apps=apps,
    )
    return org, owner, admin, member


async def test_upsert_is_a_rerun_not_an_addition(db_async: AsyncSession) -> None:
    org, *_ = await _org(db_async)
    await service.upsert_counts(db_async, day=DAY, rows=_rows(org.id, 7))
    await service.upsert_counts(db_async, day=DAY, rows=_rows(org.id, 9))
    await db_async.commit()
    stored = (
        await db_async.scalars(
            select(DailyCount).where(DailyCount.organisation_id == org.id)
        )
    ).all()
    assert [row.count for row in stored] == [9]
    assert stored[0].source == "server"


async def test_bookings_source_counts_history_rows_per_organisation(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio_a = await _studio(db_async, async_client)
    studio_b = await _studio(db_async, async_client)
    for studio, email in (
        (studio_a, "a@example.com"),
        (studio_a, "b@example.com"),
        (studio_b, "c@example.com"),
    ):
        starts_at = (await _slots(async_client, studio))[0]
        response = await book_known(
            db_async,
            async_client,
            studio,
            starts_at,
            customer_name="Test Person",
            customer_email=email,
            customer_phone="+1 473 555 0100",
        )
        assert response.status_code == 201, response.text
    noon = datetime.combine(DAY, time(12, 0))
    await db_async.execute(update(BookingEvent).values(created_at=noon))
    await db_async.commit()
    rows = await events_per_organisation(db_async, DAY)
    created = {r.organisation_id: r.count for r in rows if r.event == "booking_created"}
    assert created[studio_a.org_id] == 2
    assert created[studio_b.org_id] == 1
    assert all(r.app == "bookings" for r in rows)
    assert await events_per_organisation(db_async, DAY + timedelta(days=1)) == []


async def test_small_days_are_withheld_never_merged(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    org, owner, *_ = await _org(db_async)
    for offset, count in enumerate((12, 3, 1, 8)):
        await service.upsert_counts(
            db_async, day=DAY + timedelta(days=offset), rows=_rows(org.id, count)
        )
    await db_async.commit()

    async def ask(start: str, end: str) -> dict:
        response = await async_client.get(
            f"{API}/dashboard",
            params={"start": start, "end": end},
            headers=headers_for(owner, org.id),
        )
        assert response.status_code == 200, response.text
        return response.json()["events"][0]

    event = await ask("2026-12-10", "2026-12-20")
    assert [d["count"] for d in event["days"]] == [12, None, None, 8]
    assert event["total"] == 20
    assert "other" not in event
    # Overlapping ranges must not let a small day be recovered by subtraction.
    shorter = await ask("2026-12-10", "2026-12-11")
    assert shorter["total"] == 12
    assert shorter["total"] == event["total"] - 8


async def test_an_event_with_only_small_days_shows_no_number(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    org, owner, *_ = await _org(db_async)
    for offset, count in enumerate((3, 4)):
        await service.upsert_counts(
            db_async, day=DAY + timedelta(days=offset), rows=_rows(org.id, count)
        )
    await db_async.commit()
    response = await async_client.get(
        f"{API}/dashboard",
        params={"start": "2026-12-10", "end": "2026-12-12"},
        headers=headers_for(owner, org.id),
    )
    event = response.json()["events"][0]
    assert [d["count"] for d in event["days"]] == [None, None]
    assert event["total"] == 0


async def test_dashboard_is_scoped_to_the_organisation(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    mine, owner, *_ = await _org(db_async)
    other, *_ = await _org(db_async)
    await service.upsert_counts(db_async, day=DAY, rows=_rows(other.id, 50))
    await db_async.commit()
    response = await async_client.get(
        f"{API}/dashboard",
        params={"start": "2026-12-10", "end": "2026-12-10"},
        headers=headers_for(owner, mine.id),
    )
    assert response.json()["events"] == []
    # Naming the other organisation without being its member is refused.
    refused = await async_client.get(
        f"{API}/dashboard",
        params={"start": "2026-12-10", "end": "2026-12-10"},
        headers=headers_for(owner, other.id),
    )
    assert refused.status_code == 404


async def test_a_plain_member_and_an_unentitled_organisation_are_refused(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    org, _, _, member = await _org(db_async)
    params = {"start": "2026-12-10", "end": "2026-12-10"}
    denied = await async_client.get(
        f"{API}/dashboard", params=params, headers=headers_for(member, org.id)
    )
    assert denied.status_code == 403
    off, owner, *_ = await _org(db_async, apps=())
    not_switched_on = await async_client.get(
        f"{API}/dashboard", params=params, headers=headers_for(owner, off.id)
    )
    assert not_switched_on.status_code == 403


async def test_range_must_be_ordered_and_bounded(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    org, owner, *_ = await _org(db_async)
    for start, end in (("2026-12-10", "2026-12-01"), ("2024-01-01", "2026-12-01")):
        response = await async_client.get(
            f"{API}/dashboard",
            params={"start": start, "end": end},
            headers=headers_for(owner, org.id),
        )
        assert response.status_code == 400


async def test_export_is_csv_with_the_same_rule(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    org, owner, *_ = await _org(db_async)
    await service.upsert_counts(db_async, day=DAY, rows=_rows(org.id, 12))
    await service.upsert_counts(
        db_async, day=DAY + timedelta(days=1), rows=_rows(org.id, 2)
    )
    await db_async.commit()
    response = await async_client.get(
        f"{API}/export",
        params={"start": "2026-12-10", "end": "2026-12-12"},
        headers=headers_for(owner, org.id),
    )
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/csv")
    lines = response.text.strip().splitlines()
    assert lines[0] == "day,app,event,dimension,value,count"
    assert lines[1:] == [
        "2026-12-10,bookings,booking_confirmed,,,12",
        "2026-12-11,bookings,booking_confirmed,,,fewer than 5",
    ]


async def test_export_neutralises_formula_text(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    org, owner, *_ = await _org(db_async)
    await service.upsert_counts(
        db_async,
        day=DAY,
        rows=[
            sources.CountRow(
                organisation_id=org.id,
                app="bookings",
                event="booking_created",
                count=9,
                dimension_name="x",
                dimension_value="=1+1",
            )
        ],
    )
    await db_async.commit()
    response = await async_client.get(
        f"{API}/export",
        params={"start": "2026-12-10", "end": "2026-12-10"},
        headers=headers_for(owner, org.id),
    )
    assert "'=1+1" in response.text


async def test_only_an_owner_switches_the_dashboard(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    org, owner, admin, _ = await _org(db_async, apps=())
    params = {"start": "2026-12-10", "end": "2026-12-10"}
    refused = await async_client.put(
        f"{API}/dashboard-switch",
        json={"enabled": True},
        headers=headers_for(admin, org.id),
    )
    assert refused.status_code == 403
    on = await async_client.put(
        f"{API}/dashboard-switch",
        json={"enabled": True},
        headers=headers_for(owner, org.id),
    )
    assert on.status_code == 200
    assert on.json() == {"enabled": True}
    audited = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.record_type == "organisation_app",
                AuditEntry.organisation_id == org.id,
            )
        )
    ).all()
    assert audited, "switching the dashboard on must leave an audit entry"
    assert all(entry.actor_user_id == owner.id for entry in audited)
    read = await async_client.get(
        f"{API}/dashboard", params=params, headers=headers_for(admin, org.id)
    )
    assert read.status_code == 200
    off = await async_client.put(
        f"{API}/dashboard-switch",
        json={"enabled": False},
        headers=headers_for(owner, org.id),
    )
    assert off.json() == {"enabled": False}
    gone = await async_client.get(
        f"{API}/dashboard", params=params, headers=headers_for(admin, org.id)
    )
    assert gone.status_code == 403


async def test_rollup_runs_every_registered_source(db_async: AsyncSession) -> None:
    org, *_ = await _org(db_async)

    async def fake(_session: AsyncSession, _day: date) -> list[sources.CountRow]:
        return _rows(org.id, 6, event="fake_event")

    sources.register_source("fake-test", fake)
    try:
        written = await service.rollup_day(db_async, DAY)
    finally:
        sources._sources.pop("fake-test", None)
    assert written >= 1
    stored = await db_async.scalar(
        select(DailyCount.count).where(
            DailyCount.organisation_id == org.id, DailyCount.event == "fake_event"
        )
    )
    assert stored == 6


async def test_a_reschedule_does_not_change_status_counts(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    starts_at = (await _slots(async_client, studio))[0]
    response = await book_known(
        db_async,
        async_client,
        studio,
        starts_at,
        customer_name="Test Person",
        customer_email="r@example.com",
        customer_phone="+1 473 555 0100",
    )
    assert response.status_code == 201, response.text
    booking_id = uuid.UUID(response.json()["booking"]["id"])
    status = (await db_async.get(Booking, booking_id)).status
    noon = datetime.combine(DAY, time(12, 0))
    for note in ("Rescheduled from 2026-12-09T10:00Z by customer", "Paid by hand"):
        db_async.add(
            BookingEvent(
                booking_id=booking_id,
                organisation_id=studio.org_id,
                from_status=status,
                to_status=status,
                note=note,
                created_at=noon,
            )
        )
    await db_async.execute(
        update(BookingEvent)
        .where(BookingEvent.from_status.is_(None))
        .values(created_at=noon)
    )
    await db_async.commit()
    counts = {
        r.event: r.count
        for r in await events_per_organisation(db_async, DAY)
        if r.organisation_id == studio.org_id
    }
    assert counts["booking_rescheduled"] == 1
    assert counts["booking_created"] == 1
    # The two same-status rows added nothing to any status count.
    assert set(counts) <= {
        "booking_created",
        "booking_confirmed",
        "booking_rescheduled",
    }
    assert counts.get("booking_confirmed", 0) <= 1


async def test_real_reschedules_count_as_rescheduled_not_as_status_changes(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """Both reschedule routes (business and customer) are counted through the
    shared note prefix, and neither moves a status count."""
    studio, booking_id = await _booked(db_async, async_client)
    slots = await _slots(async_client, studio)
    staff = await _move(async_client, studio, booking_id, slots[-1])
    assert staff.status_code == 200, staff.text

    free = await _slots(async_client, studio)
    created = await _book(async_client, studio, free[0])
    assert created.status_code == 201, created.text
    token = created.json()["manage_token"]
    customer = await async_client.post(
        f"{PUBLIC}/{token}/reschedule", json={"starts_at": free[-1]}
    )
    assert customer.status_code == 200, customer.text

    today = utc_now().date()
    counts = {
        r.event: r.count
        for r in await events_per_organisation(db_async, today)
        if r.organisation_id == studio.org_id
    }
    assert counts["booking_rescheduled"] == 2
    # Two bookings were made; the moves added nothing else.
    assert counts["booking_created"] == 2
    assert set(counts) <= {
        "booking_created",
        "booking_confirmed",
        "booking_rescheduled",
    }
