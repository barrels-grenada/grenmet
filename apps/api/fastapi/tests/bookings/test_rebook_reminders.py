"""Reminders to book again (#2054, owner decisions 28 Nov 2026).

A business sets "remind after N days" per service; the booking form then shows an
unticked box, and a customer who ticks it gets one email at 10:00 local time on the
day it is due, linking to the booking page with the same service chosen. Nothing is
sent for a visit that did not go ahead, once the customer has booked again, when
the business switches the offer off, to an erased contact, or more than a week late.
"""

import uuid
from datetime import datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.bookings import reminders
from src.bookings.emails import interval_text
from src.bookings.models import Booking, BookingProfile, BookingStatus, Customer
from src.contacts.models import Contact
from src.outbox import Outbox
from src.utils.datetime import utc_now
from src.utils.timezones import utc_to_local, zone
from tests.bookings.test_public_bookings import (
    API,
    Studio,
    _book,
    _booking_for,
    _emails,
    _slots,
    _studio,
)
from tests.email_payload import payload_html


async def _set_days(
    client: httpx.AsyncClient, studio: Studio, days: object
) -> httpx.Response:
    return await client.patch(
        f"{API}/org/services/{studio.service_id}",
        headers=studio.headers,
        json={"rebook_after_days": days},
    )


async def _asked(
    db: AsyncSession, client: httpx.AsyncClient, *, days: int = 42
) -> tuple[Studio, dict[str, Any], Booking]:
    """A studio whose service offers the reminder, and a booking that asked."""
    studio = await _studio(db, client)
    assert (await _set_days(client, studio, days)).status_code == 200
    starts_at = (await _slots(client, studio))[0]
    made = await _book(
        client,
        studio,
        starts_at,
        rebook_reminder=True,
        customer_email="ada-rebook@example.com",
    )
    assert made.status_code == 201, made.text
    receipt = made.json()
    booking = await _booking_for(db, receipt["booking"]["id"])
    return studio, receipt, booking


def _due(booking: Booking, days: int = 42) -> datetime:
    """The test studio keeps the default zone, Grenada."""
    return reminders.rebook_due_at(booking.ends_at, days, "America/Grenada")


async def _run(db: AsyncSession, studio: Studio, now: datetime) -> int:
    queued = await reminders.enqueue_due_rebook_reminders(
        db, now=now, organisation_id=studio.org_id
    )
    await db.commit()
    return queued


def _rebook_rows(rows: list[Outbox], booking_id: object) -> list[Outbox]:
    return [row for row in rows if row.dedupe_key == f"booking-rebook:{booking_id}"]


@pytest.mark.parametrize(
    ("days", "text"),
    [(1, "a day"), (7, "a week"), (10, "10 days"), (42, "6 weeks")],
)
def test_the_gap_is_said_in_weeks_when_it_is_whole_weeks(days: int, text: str) -> None:
    assert interval_text(days) == text


async def test_a_service_offers_no_reminder_until_the_studio_sets_days(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    page = await async_client.get(f"{API}/public/{studio.slug}")
    assert [s["rebook_after_days"] for s in page.json()["services"]] == [None]

    assert (await _set_days(async_client, studio, 42)).json()["rebook_after_days"] == 42
    page = await async_client.get(f"{API}/public/{studio.slug}")
    assert [s["rebook_after_days"] for s in page.json()["services"]] == [42]

    assert (await _set_days(async_client, studio, None)).status_code == 200
    services = await async_client.get(f"{API}/org/services", headers=studio.headers)
    assert [s["rebook_after_days"] for s in services.json()] == [None]


@pytest.mark.parametrize("days", [0, 366, -1])
async def test_days_outside_one_to_365_are_refused(
    db_async: AsyncSession, async_client: httpx.AsyncClient, days: int
) -> None:
    studio = await _studio(db_async, async_client)
    assert (await _set_days(async_client, studio, days)).status_code == 422


async def test_an_add_on_offers_no_reminder(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    created = await async_client.post(
        f"{API}/org/services",
        headers=studio.headers,
        json={
            "name": "Glitter",
            "duration_min": 15,
            "is_add_on": True,
            "rebook_after_days": 30,
        },
    )
    assert created.status_code == 201, created.text
    assert created.json()["rebook_after_days"] is None


async def test_the_box_means_nothing_when_the_service_offers_no_reminder(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    starts_at = (await _slots(async_client, studio))[0]
    made = await _book(async_client, studio, starts_at, rebook_reminder=True)
    assert made.status_code == 201, made.text
    booking = await _booking_for(db_async, made.json()["booking"]["id"])
    assert booking.rebook_reminder is False
    assert made.json()["booking"]["rebook_reminder_days"] is None


async def test_an_unticked_box_asks_for_nothing(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    assert (await _set_days(async_client, studio, 42)).status_code == 200
    starts_at = (await _slots(async_client, studio))[0]
    made = await _book(async_client, studio, starts_at)
    assert made.status_code == 201, made.text
    booking = await _booking_for(db_async, made.json()["booking"]["id"])
    assert booking.rebook_reminder is False
    due = _due(booking)
    assert await _run(db_async, studio, due) == 0


async def test_a_customer_who_asked_gets_one_email_at_ten_local_on_the_day(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, receipt, booking = await _asked(db_async, async_client)
    assert receipt["booking"]["rebook_reminder_days"] == 42
    detail = await async_client.get(
        f"{API}/org/bookings/{booking.id}", headers=studio.headers
    )
    assert detail.json()["rebook_reminder"] is True

    due = _due(booking)
    local = utc_to_local(due, zone("America/Grenada"))
    assert (local.hour, local.minute) == (10, 0)
    assert (
        local.date()
        == utc_to_local(
            booking.ends_at + timedelta(days=42), zone("America/Grenada")
        ).date()
    )

    assert await _run(db_async, studio, due - timedelta(minutes=1)) == 0
    assert await _run(db_async, studio, due) == 1
    assert await _run(db_async, studio, due + timedelta(hours=1)) == 0
    [row] = _rebook_rows(await _emails(db_async, studio.org_id), booking.id)
    assert row.payload["subject"] == (
        "Time to book your next Classic full set at Babydoll Beauty Bar?"
    )
    # Not a transactional mail: the sender skips addresses that unsubscribed.
    assert row.payload["transactional"] is False
    html = payload_html(row.payload)
    assert f"/{studio.slug}?service={studio.service_id}" in html
    assert "6 weeks" in html
    assert "only once" in html
    assert str(receipt["manage_token"]) not in html


async def test_no_reminder_for_a_visit_that_did_not_go_ahead(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, receipt, booking = await _asked(db_async, async_client)
    cancelled = await async_client.post(
        f"{API}/public/bookings/{receipt['manage_token']}/cancel"
    )
    assert cancelled.status_code == 200, cancelled.text
    assert await _run(db_async, studio, _due(booking)) == 0


async def test_no_reminder_once_the_customer_has_booked_again(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, _, booking = await _asked(db_async, async_client)
    later = (await _slots(async_client, studio))[-1]
    # Entered by the business (a phone booking): same email, so same customer.
    again = await async_client.post(
        f"{API}/org/bookings",
        headers={**studio.headers, "Idempotency-Key": uuid.uuid4().hex},
        json={
            "service_id": studio.service_id,
            "provider_id": studio.provider_ids[0],
            "starts_at": later,
            "customer_name": "Ada Lovelace",
            "customer_email": "ada-rebook@example.com",
        },
    )
    assert again.status_code == 201, again.text
    assert await _run(db_async, studio, _due(booking)) == 0


async def test_no_reminder_once_the_business_switches_the_offer_off(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, _, booking = await _asked(db_async, async_client)
    assert (await _set_days(async_client, studio, None)).status_code == 200
    assert await _run(db_async, studio, _due(booking)) == 0


async def test_the_live_setting_decides_the_day(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """A business that changes 42 days to 28 reminds on the new day."""
    studio, _, booking = await _asked(db_async, async_client)
    assert (await _set_days(async_client, studio, 28)).status_code == 200
    assert await _run(db_async, studio, _due(booking, 28)) == 1


async def test_no_reminder_to_an_erased_contact(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, _, booking = await _asked(db_async, async_client)
    contact_id = await db_async.scalar(
        select(Customer.contact_id).where(Customer.id == booking.customer_id)
    )
    await db_async.execute(
        update(Contact).where(Contact.id == contact_id).values(email=None)
    )
    await db_async.commit()
    assert await _run(db_async, studio, _due(booking)) == 0


async def test_a_reminder_more_than_a_week_late_is_dropped(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, _, booking = await _asked(db_async, async_client)
    due = _due(booking)
    assert await _run(db_async, studio, due + reminders.REBOOK_LATEST) == 0
    assert (
        await _run(db_async, studio, due + reminders.REBOOK_LATEST - timedelta(hours=1))
        == 1
    )


async def test_reminders_already_sent_never_crowd_out_newly_due_ones(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """With a batch of one, the second customer is still reached: the first
    reminder, once queued, is left out of the query instead of filling the batch."""
    monkeypatch.setattr(reminders, "REBOOK_BATCH", 1)
    studio, _, first = await _asked(db_async, async_client)
    first_id, first_due = first.id, _due(first)
    later = (await _slots(async_client, studio))[-1]
    made = await _book(
        async_client,
        studio,
        later,
        rebook_reminder=True,
        customer_email="grace-rebook@example.com",
    )
    assert made.status_code == 201, made.text
    second = await _booking_for(db_async, made.json()["booking"]["id"])
    moment = max(first_due, _due(second))
    assert await _run(db_async, studio, moment) == 1
    assert await _run(db_async, studio, moment) == 1
    assert await _run(db_async, studio, moment) == 0
    rows = await _emails(db_async, studio.org_id)
    assert _rebook_rows(rows, first_id)
    assert _rebook_rows(rows, second.id)


async def test_no_reminder_for_a_no_show(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, _, booking = await _asked(db_async, async_client)
    await db_async.execute(
        update(Booking)
        .where(Booking.id == booking.id)
        .values(status=BookingStatus.NO_SHOW.value)
    )
    await db_async.commit()
    assert await _run(db_async, studio, _due(booking)) == 0


async def test_no_reminder_while_the_business_is_paused(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, _, booking = await _asked(db_async, async_client)
    await db_async.execute(
        update(BookingProfile)
        .where(BookingProfile.organisation_id == studio.org_id)
        .values(paused_at=utc_now())
    )
    await db_async.commit()
    assert await _run(db_async, studio, _due(booking)) == 0


async def test_no_reminder_for_a_service_no_longer_offered(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, _, booking = await _asked(db_async, async_client)
    retired = await async_client.patch(
        f"{API}/org/services/{studio.service_id}",
        headers=studio.headers,
        json={"active": False},
    )
    assert retired.status_code == 200, retired.text
    assert await _run(db_async, studio, _due(booking)) == 0


async def test_a_later_booking_that_was_cancelled_does_not_stop_the_reminder(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, _, booking = await _asked(db_async, async_client)
    later = (await _slots(async_client, studio))[-1]
    again = await async_client.post(
        f"{API}/org/bookings",
        headers={**studio.headers, "Idempotency-Key": uuid.uuid4().hex},
        json={
            "service_id": studio.service_id,
            "provider_id": studio.provider_ids[0],
            "starts_at": later,
            "customer_name": "Ada Lovelace",
            "customer_email": "ada-rebook@example.com",
        },
    )
    assert again.status_code == 201, again.text
    cancelled = await async_client.post(
        f"{API}/org/bookings/{again.json()['id']}/cancel",
        headers=studio.headers,
        json={"reason": "Changed plans"},
    )
    assert cancelled.status_code == 200, cancelled.text
    assert await _run(db_async, studio, _due(booking)) == 1


def _stop_token_from(html: str) -> str:
    import re

    match = re.search(r"/reminders/stop/([A-Za-z0-9._-]+)", html)
    assert match, "the reminder links to its stop page"
    return match.group(1)


async def test_the_reminder_links_to_a_stop_page_and_says_how_to_unsubscribe(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.config import settings

    monkeypatch.setattr(settings, "API_BASE_URL", "https://api.example.test")
    studio, _, booking = await _asked(db_async, async_client)
    assert await _run(db_async, studio, _due(booking)) == 1
    [row] = _rebook_rows(await _emails(db_async, studio.org_id), booking.id)
    html = payload_html(row.payload)
    token = _stop_token_from(html)
    assert "Stop them" in html
    # The one-click target the sender turns into List-Unsubscribe headers.
    assert row.payload["props"]["unsubscribeLink"] == (
        f"https://api.example.test/api/v1/bookings/public/rebook-reminders/{token}/stop"
    )


async def test_a_stop_token_stops_the_customers_reminders_and_nothing_else(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, receipt, booking = await _asked(db_async, async_client)
    assert await _run(db_async, studio, _due(booking)) == 1
    [row] = _rebook_rows(await _emails(db_async, studio.org_id), booking.id)
    token = _stop_token_from(payload_html(row.payload))

    # The stop link is not a manage link: it opens nothing.
    assert (await async_client.get(f"{API}/public/bookings/{token}")).status_code == 404
    # One-click clients POST a form body; any body is accepted.
    stopped = await async_client.post(
        f"{API}/public/rebook-reminders/{token}/stop",
        content="List-Unsubscribe=One-Click",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    assert stopped.status_code == 204, stopped.text
    again = await async_client.post(f"{API}/public/rebook-reminders/{token}/stop")
    assert again.status_code == 204
    refreshed = await _booking_for(db_async, str(booking.id))
    assert refreshed.rebook_reminder is False
    detail = await async_client.get(f"{API}/public/bookings/{receipt['manage_token']}")
    assert detail.json()["rebook_reminder_days"] is None


async def test_the_manage_page_can_stop_the_reminder_before_it_is_sent(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, receipt, booking = await _asked(db_async, async_client)
    stopped = await async_client.post(
        f"{API}/public/rebook-reminders/{receipt['manage_token']}/stop"
    )
    assert stopped.status_code == 204, stopped.text
    assert await _run(db_async, studio, _due(booking)) == 0


@pytest.mark.usefixtures("db_async")
@pytest.mark.parametrize("token", ["v1.0000.1.bad-tag-value", "not-a-real-token-123"])
async def test_an_unknown_stop_token_is_the_usual_404(
    async_client: httpx.AsyncClient, token: str
) -> None:
    response = await async_client.post(f"{API}/public/rebook-reminders/{token}/stop")
    assert response.status_code == 404


async def test_a_stop_token_opens_no_manage_route_and_must_be_genuine(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """The stop link can only stop reminders: every manage route refuses it, and an
    expired or tampered stop link is the usual 404."""
    from src.bookings import manage_link

    _, _, booking = await _asked(db_async, async_client)
    token = manage_link.mint(
        booking.id,
        booking.ends_at,
        purpose=manage_link.PURPOSE_REBOOK_STOP,
        valid_until=booking.ends_at + timedelta(days=90),
    )
    for method, path in (
        ("GET", ""),
        ("POST", "/cancel"),
        ("POST", "/reschedule"),
        ("GET", "/ics"),
    ):
        response = await async_client.request(
            method, f"{API}/public/bookings/{token}{path}", json={}
        )
        assert response.status_code in (404, 422), (path, response.status_code)
        assert response.status_code != 200
    expired = manage_link.mint(
        booking.id,
        booking.ends_at,
        purpose=manage_link.PURPOSE_REBOOK_STOP,
        valid_until=booking.ends_at - timedelta(days=400),
    )
    tampered = token[:-2] + ("AA" if not token.endswith("AA") else "BB")
    for bad in (expired, tampered):
        refused = await async_client.post(f"{API}/public/rebook-reminders/{bad}/stop")
        assert refused.status_code == 404
    refreshed = await _booking_for(db_async, str(booking.id))
    assert refreshed.rebook_reminder is True
