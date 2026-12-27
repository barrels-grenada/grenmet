"""Mail about a booking is checked right before it is sent.

It can wait for hours when the provider is down. Meanwhile the booking can be cancelled
or moved, and a customer can stop a reminder, book again or leave the waitlist.
"""

import uuid
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.bookings import reminders, waitlist
from src.bookings.models import Booking, BookingStatus, WaitlistEntry
from src.domains import worker_modules
from src.notifications.outbox_handlers import EMAIL_SEND
from src.outbox import OutboxMessage
from src.utils.datetime import utc_now
from tests.bookings.test_public_bookings import (
    API,
    Studio,
    _booked,
    _booking_for,
    _emails,
)
from tests.bookings.test_rebook_reminders import _asked, _due
from tests.bookings.test_rebook_reminders import _run as _run_rebook
from tests.events.test_paid_orders import sent_emails  # noqa: F401  (fixture)

pytestmark = pytest.mark.usefixtures("production_delivery")


@pytest.fixture
def subjects(request: pytest.FixtureRequest) -> Callable[[], list[str]]:
    """The subjects of the reminders that left."""
    sent = request.getfixturevalue("sent_emails")
    return lambda: [
        mail["subject"] for mail in sent if mail["subject"].startswith("Reminder")
    ]


async def _send(db: AsyncSession, studio: Studio, now: datetime | None = None) -> None:
    del studio
    db.expire_all()
    await outbox.drain(db, only_topics={EMAIL_SEND}, now=now)


async def _reminders(db: AsyncSession, studio: Studio) -> list[outbox.Outbox]:
    prefix = reminders.REMINDER_DEDUPE_PREFIX
    rows = [
        row
        for row in await _emails(db, studio.org_id)
        if row.dedupe_key.startswith(prefix)
    ]
    return sorted(rows, key=lambda row: row.created_at)


async def _waiting_reminder(
    db: AsyncSession, client: httpx.AsyncClient
) -> tuple[Studio, dict, list[str]]:
    """A booking whose reminder is queued and not sent yet."""
    studio, receipt, slots = await _booked(db, client, reminder_lead_hours=48)
    booking = await _booking_for(db, receipt["booking"]["id"])
    queued = await reminders.enqueue_due_reminders(
        db,
        now=booking.starts_at - timedelta(hours=1),
        organisation_id=studio.org_id,
    )
    assert queued == 1
    await db.commit()
    return studio, receipt, slots


def test_the_worker_knows_the_checks() -> None:
    assert {
        "src.bookings.reminders",
        "src.bookings.outbox_handlers",
        "src.events.reminders",
    } <= set(worker_modules())


async def test_an_unchanged_booking_is_reminded(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    subjects: Callable[[], list[str]],
) -> None:
    studio, _, _ = await _waiting_reminder(db_async, async_client)
    await _send(db_async, studio)
    assert len(subjects()) == 1


async def test_a_cancelled_booking_is_not_reminded(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    subjects: Callable[[], list[str]],
) -> None:
    studio, receipt, _ = await _waiting_reminder(db_async, async_client)
    token = receipt["manage_token"]
    gone = await async_client.post(f"{API}/public/bookings/{token}/cancel")
    assert gone.status_code == 200, gone.text

    await _send(db_async, studio)

    assert subjects() == []
    [row] = await _reminders(db_async, studio)
    assert row.status == "done"


async def test_a_moved_booking_is_reminded_once_and_of_its_new_time(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    subjects: Callable[[], list[str]],
) -> None:
    studio, receipt, slots = await _waiting_reminder(db_async, async_client)
    token = receipt["manage_token"]
    moved = await async_client.post(
        f"{API}/public/bookings/{token}/reschedule", json={"starts_at": slots[-1]}
    )
    assert moved.status_code == 200, moved.text

    await _send(db_async, studio)

    assert subjects() == []  # the one with the old time is dropped
    starts_at = (await _booking_for(db_async, receipt["booking"]["id"])).starts_at
    due = starts_at - timedelta(hours=48)
    old, new = await _reminders(db_async, studio)
    old_id = old.id
    assert old.status == "done"
    assert abs(new.next_attempt_at - max(due, utc_now())) < timedelta(minutes=1)
    assert new.payload["useless_after"] == starts_at.isoformat()

    await _send(db_async, studio, now=max(due, utc_now()) + timedelta(minutes=1))
    assert len(subjects()) == 1

    # The hourly job does not add another, also once the first row was cleaned up.
    await db_async.execute(
        update(outbox.Outbox)
        .where(outbox.Outbox.id == old_id)
        .values(dedupe_key=f"gone:{uuid.uuid4()}")
    )
    again = await reminders.enqueue_due_reminders(
        db_async,
        now=starts_at - timedelta(hours=1),
        organisation_id=studio.org_id,
    )
    assert again == 0


async def test_a_reminder_of_the_release_before_goes_out(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    subjects: Callable[[], list[str]],
) -> None:
    """Its payload does not say which time it was written for."""
    studio, _, _ = await _waiting_reminder(db_async, async_client)
    [row] = await _reminders(db_async, studio)
    row.payload = {k: v for k, v in row.payload.items() if k != "useless_after"}
    await db_async.commit()
    await _send(db_async, studio)
    assert len(subjects()) == 1


def _message(key: str) -> OutboxMessage:
    return OutboxMessage(
        id=uuid.uuid4(),
        organisation_id=None,
        topic=EMAIL_SEND,
        payload={},
        dedupe_key=key,
        attempts=0,
    )


async def _stopped(db: AsyncSession, booking: Booking) -> None:
    booking.rebook_reminder = False
    await db.commit()


async def _did_not_happen(db: AsyncSession, booking: Booking) -> None:
    booking.status = BookingStatus.CANCELLED.value
    await db.commit()


@pytest.mark.parametrize("change", [None, _stopped, _did_not_happen])
async def test_a_reminder_to_book_again_is_checked(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    change: Callable[[AsyncSession, Booking], Awaitable[None]] | None,
) -> None:
    studio, _, booking = await _asked(db_async, async_client)
    assert await _run_rebook(db_async, studio, _due(booking)) == 1
    message = _message(f"{reminders.REBOOK_DEDUPE_PREFIX}{booking.id}")
    if change is not None:
        await change(db_async, booking)
    reason = await reminders._rebook_not_to_send(db_async, message)
    assert (reason is None) == (change is None)


@pytest.mark.parametrize(
    ("status", "wanted"), [("active", True), ("left", False), ("booked", False)]
)
async def test_a_waitlist_notice_is_checked(
    monkeypatch: pytest.MonkeyPatch,
    db_async: AsyncSession,
    status: str,
    wanted: bool,
) -> None:
    entry = uuid.uuid4()

    async def stored(query: object) -> str:
        assert "waitlist" in str(query)
        return status

    monkeypatch.setattr(db_async, "scalar", stored)
    message = _message(f"{waitlist.NOTICE_PREFIX}{entry}:digest")
    assert (await waitlist._notice_not_to_send(db_async, message) is None) == wanted


async def test_a_waitlist_entry_that_is_gone_gets_no_notice(
    db_async: AsyncSession,
) -> None:
    entry = uuid.uuid4()
    assert not await db_async.scalar(
        select(WaitlistEntry.id).where(WaitlistEntry.id == entry)
    )
    message = _message(f"{waitlist.NOTICE_PREFIX}{entry}:digest")
    assert await waitlist._notice_not_to_send(db_async, message) is not None
