"""Per-business reminder lead time (#1377): ``reminder_lead_hours`` is 2, 12, 24 or 48
(default 24, the old fixed window). The profile refuses any other value, keeps the
stored one when a PUT leaves it out, and ``enqueue_due_reminders`` reminds each
booking once at its business's lead time, never twice when the lead time changes."""

from datetime import timedelta

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox, recipients
from src.bookings import reminders
from src.email_config import email_settings
from src.notifications import outbox_handlers
from tests.bookings.test_public_bookings import (
    API,
    Studio,
    _book,
    _booked,
    _booking_for,
    _emails,
    _reminder_rows,
    _slots,
    _studio,
)

CHOICES = (2, 12, 24, 48)


async def _profile(client: httpx.AsyncClient, studio: Studio) -> dict:
    response = await client.get(f"{API}/org/profile", headers=studio.headers)
    assert response.status_code == 200, response.text
    return response.json()


async def _set_lead(
    client: httpx.AsyncClient, studio: Studio, value: object
) -> httpx.Response:
    return await client.put(
        f"{API}/org/profile",
        headers=studio.headers,
        json={
            "public_slug": studio.slug,
            "display_name": "Babydoll Beauty Bar",
            "enabled": True,
            "reminder_lead_hours": value,
        },
    )


async def test_a_new_profile_reminds_24_hours_ahead(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    assert (await _profile(async_client, studio))["reminder_lead_hours"] == 24


async def test_each_choice_round_trips_and_a_put_without_it_keeps_it(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    for value in CHOICES:
        response = await _set_lead(async_client, studio, value)
        assert response.status_code == 200, response.text
        assert response.json()["reminder_lead_hours"] == value
    # A client that does not know the field leaves it out: the stored 48 stays.
    kept = await async_client.put(
        f"{API}/org/profile",
        headers=studio.headers,
        json={"public_slug": studio.slug, "display_name": "Renamed"},
    )
    assert kept.status_code == 200, kept.text
    assert (await _profile(async_client, studio))["reminder_lead_hours"] == 48


@pytest.mark.parametrize("value", [0, 1, 6, 25, 36, 72, -24, 24.5, None, "soon"])
async def test_any_other_lead_time_is_refused(
    db_async: AsyncSession, async_client: httpx.AsyncClient, value: object
) -> None:
    studio = await _studio(db_async, async_client, reminder_lead_hours=12)
    response = await _set_lead(async_client, studio, value)
    assert response.status_code == 422, (value, response.text)
    assert (await _profile(async_client, studio))["reminder_lead_hours"] == 12


@pytest.mark.parametrize("hours", CHOICES)
async def test_the_reminder_goes_out_at_the_business_lead_time(
    db_async: AsyncSession, async_client: httpx.AsyncClient, hours: int
) -> None:
    studio, receipt, _ = await _booked(
        db_async, async_client, reminder_lead_hours=hours
    )
    booking = await _booking_for(db_async, str(receipt["booking"]["id"]))
    once = {"organisation_id": studio.org_id}
    too_early = booking.starts_at - timedelta(hours=hours, minutes=1)
    assert await reminders.enqueue_due_reminders(db_async, now=too_early, **once) == 0
    on_the_dot = booking.starts_at - timedelta(hours=hours)
    assert await reminders.enqueue_due_reminders(db_async, now=on_the_dot, **once) == 1
    await db_async.commit()
    assert (
        len(_reminder_rows(await _emails(db_async, studio.org_id), str(booking.id)))
        == 1
    )


async def test_two_businesses_are_reminded_at_their_own_lead_times(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    early, early_receipt, _ = await _booked(
        db_async, async_client, reminder_lead_hours=48
    )
    late, late_receipt, _ = await _booked(db_async, async_client, reminder_lead_hours=2)
    # _booking_for expires the session, so read each start before the next load.
    early_start = (
        await _booking_for(db_async, str(early_receipt["booking"]["id"]))
    ).starts_at
    late_start = (
        await _booking_for(db_async, str(late_receipt["booking"]["id"]))
    ).starts_at
    # Both studios book the same first slot, so one moment is 30 hours before both.
    assert early_start == late_start
    moment = early_start - timedelta(hours=30)
    for studio, expected in ((early, 1), (late, 0)):
        queued = await reminders.enqueue_due_reminders(
            db_async, now=moment, organisation_id=studio.org_id
        )
        assert queued == expected, studio.org_id


async def test_a_shorter_lead_time_does_not_remind_a_reminded_booking_again(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, receipt, _ = await _booked(db_async, async_client, reminder_lead_hours=48)
    booking = await _booking_for(db_async, str(receipt["booking"]["id"]))
    once = {"organisation_id": studio.org_id}
    first = booking.starts_at - timedelta(hours=47)
    assert await reminders.enqueue_due_reminders(db_async, now=first, **once) == 1
    await db_async.commit()

    response = await _set_lead(async_client, studio, 2)
    assert response.status_code == 200, response.text
    for hours_before in (24, 12, 2, 1):
        moment = booking.starts_at - timedelta(hours=hours_before)
        assert await reminders.enqueue_due_reminders(db_async, now=moment, **once) == 0
    await db_async.commit()
    assert (
        len(_reminder_rows(await _emails(db_async, studio.org_id), str(booking.id)))
        == 1
    )


async def test_a_longer_lead_time_reminds_a_booking_not_yet_reminded_once(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, receipt, _ = await _booked(db_async, async_client, reminder_lead_hours=2)
    booking = await _booking_for(db_async, str(receipt["booking"]["id"]))
    once = {"organisation_id": studio.org_id}
    moment = booking.starts_at - timedelta(hours=30)
    assert await reminders.enqueue_due_reminders(db_async, now=moment, **once) == 0

    response = await _set_lead(async_client, studio, 48)
    assert response.status_code == 200, response.text
    assert await reminders.enqueue_due_reminders(db_async, now=moment, **once) == 1
    await db_async.commit()
    later = booking.starts_at - timedelta(hours=1)
    assert await reminders.enqueue_due_reminders(db_async, now=later, **once) == 0
    await db_async.commit()
    assert (
        len(_reminder_rows(await _emails(db_async, studio.org_id), str(booking.id)))
        == 1
    )


@pytest.mark.parametrize("environment", ["staging", "production"])
async def test_staging_reminds_no_invented_customer(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    outbound_email_calls: list[dict[str, str]],
    environment: str,
) -> None:
    """The demo on staging (``scripts/seed_staging_demo.py``) books for made-up people at
    example.com. A reminder goes past the do-not-mail list, so only the list of testers
    stops it, and the job runs every hour."""
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "noreply@example.org")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    monkeypatch.setattr(email_settings, "NON_PRODUCTION_RECIPIENTS", "tester@team.test")
    customer = "demo-ca@example.com"
    topics = [outbox_handlers.EMAIL_SEND]
    studio = await _studio(db_async, async_client)
    first_slot = (await _slots(async_client, studio))[0]
    made = await _book(async_client, studio, first_slot, customer_email=customer)
    assert made.status_code == 201, made.text
    booking = await _booking_for(db_async, made.json()["booking"]["id"])
    moment = booking.starts_at - timedelta(hours=1)
    # The confirmation: the customer asked for that one.
    await outbox.drain(db_async, only_topics=topics)
    outbound_email_calls.clear()
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", environment)

    for hour in range(2):
        await reminders.enqueue_due_reminders(
            db_async,
            now=moment + timedelta(minutes=hour * 30),
            organisation_id=studio.org_id,
        )
        await db_async.commit()
        await outbox.drain(db_async, only_topics=topics)

    reminded = [call["email_to"] for call in outbound_email_calls]
    assert reminded == ([customer] if environment == "production" else [])
