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
from src.bookings.models import Booking, BookingProfile, BookingStatus, WaitlistEntry
from src.database import async_session_factory
from src.domains import worker_modules
from src.notifications import dispatch, outbox_handlers
from src.notifications.models import OutboundEmail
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


async def _send(db: AsyncSession, now: datetime | None = None) -> None:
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
    await _waiting_reminder(db_async, async_client)
    await _send(db_async)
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

    await _send(db_async)

    assert subjects() == []
    assert await _reminders(db_async, studio) == []  # its key is free again


async def test_a_booking_cancelled_during_rendering_is_not_reminded(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    subjects: Callable[[], list[str]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    studio, receipt, _ = await _waiting_reminder(db_async, async_client)
    render = dispatch._render_outbound
    cancelled = False

    async def cancel_during_render(row: OutboundEmail) -> tuple[str, str, str | None]:
        nonlocal cancelled
        if row.subject.startswith("Reminder"):
            token = receipt["manage_token"]
            response = await async_client.post(f"{API}/public/bookings/{token}/cancel")
            assert response.status_code == 200, response.text
            cancelled = True
        return await render(row)

    monkeypatch.setattr(dispatch, "_render_outbound", cancel_during_render)
    await _send(db_async)

    assert cancelled
    assert subjects() == []
    assert await _reminders(db_async, studio) == []


async def _move(
    db: AsyncSession, client: httpx.AsyncClient, receipt: dict, starts_at: str
) -> datetime:
    token = receipt["manage_token"]
    moved = await client.post(
        f"{API}/public/bookings/{token}/reschedule", json={"starts_at": starts_at}
    )
    assert moved.status_code == 200, moved.text
    return (await _booking_for(db, receipt["booking"]["id"])).starts_at


@pytest.mark.parametrize("moves", [1, 2, 3], ids=["once", "twice", "and back"])
@pytest.mark.parametrize("tried_between", [False, True])
async def test_a_moved_booking_is_reminded_once_and_of_its_last_time(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    subjects: Callable[[], list[str]],
    moves: int,
    tried_between: bool,
) -> None:
    studio, receipt, slots = await _waiting_reminder(db_async, async_client)
    once = {"organisation_id": studio.org_id}
    last = None
    for target in (slots[-1], slots[-2], slots[-1])[:moves]:
        last = await _move(db_async, async_client, receipt, target)
        if tried_between:
            await _send(db_async)
    assert last is not None
    await _send(db_async)
    assert subjects() == []  # the one with the old time is dropped

    due = last - timedelta(hours=1)
    assert await reminders.enqueue_due_reminders(db_async, now=due, **once) == 1
    await db_async.commit()
    [waiting] = [
        row for row in await _reminders(db_async, studio) if row.status == "pending"
    ]
    assert waiting.payload["written_for"] == last.isoformat()
    await _send(db_async)
    assert len(subjects()) == 1
    assert await reminders.enqueue_due_reminders(db_async, now=due, **once) == 0


@pytest.mark.parametrize("status", ["pending", "dead"])
async def test_the_new_time_does_not_wait_for_the_next_try_of_the_old_mail(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    subjects: Callable[[], list[str]],
    status: str,
) -> None:
    """The old mail failed and is tried again in hours, or was given up. The booking is
    then moved, and moved back after the new reminder was queued."""
    studio, receipt, slots = await _waiting_reminder(db_async, async_client)
    once = {"organisation_id": studio.org_id}
    [old] = await _reminders(db_async, studio)
    old_id, lost_at = old.id, utc_now() - timedelta(days=20)
    old.status, old.next_attempt_at = status, utc_now() + timedelta(hours=3)
    old.updated_at = lost_at
    await db_async.commit()

    for target in (slots[-1], slots[0]):
        start = await _move(db_async, async_client, receipt, target)
        due = start - timedelta(hours=1)
        assert await reminders.enqueue_due_reminders(db_async, now=due, **once) == 1
        assert await reminders.enqueue_due_reminders(db_async, now=due, **once) == 0
        await db_async.commit()
    kept = select(outbox.Outbox.updated_at).where(outbox.Outbox.id == old_id)
    assert await db_async.scalar(kept) == lost_at

    await _send(db_async)
    await _send(db_async, now=utc_now() + timedelta(hours=4))
    assert len(subjects()) == 1


async def test_an_old_worker_cannot_claim_the_reminder_that_was_replaced(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, receipt, slots = await _waiting_reminder(db_async, async_client)
    [old] = await _reminders(db_async, studio)
    start = await _move(db_async, async_client, receipt, slots[-1])
    assert (
        await reminders.enqueue_due_reminders(
            db_async, now=start - timedelta(hours=1), organisation_id=studio.org_id
        )
        == 1
    )
    await db_async.commit()

    async with async_session_factory() as worker:
        claimed = await worker.scalar(
            select(outbox.Outbox.id)
            .where(
                outbox.Outbox.id == old.id,
                outbox.Outbox.status == "pending",
                outbox.Outbox.next_attempt_at <= utc_now() + timedelta(seconds=1),
            )
            .with_for_update(skip_locked=True)
        )
    assert claimed is None


async def test_a_check_that_fails_is_a_failed_try(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    subjects: Callable[[], list[str]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    studio, _, _ = await _waiting_reminder(db_async, async_client)

    async def broken(*_args: object) -> str | None:
        raise RuntimeError

    with monkeypatch.context() as patch:
        patch.setitem(
            outbox_handlers._send_checks, reminders.REMINDER_DEDUPE_PREFIX, broken
        )
        await _send(db_async)
    assert subjects() == []
    [row] = await _reminders(db_async, studio)
    assert (row.status, row.attempts) == ("pending", 1)
    await _send(db_async, now=utc_now() + timedelta(hours=1))
    assert len(subjects()) == 1


@pytest.mark.parametrize("drain_first", [False, True])
async def test_a_base_reminder_is_rebuilt_after_a_move_across_midnight(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    request: pytest.FixtureRequest,
    monkeypatch: pytest.MonkeyPatch,
    drain_first: bool,
) -> None:
    sent = request.getfixturevalue("sent_emails")
    studio, receipt, _ = await _booked(db_async, async_client, reminder_lead_hours=48)
    booking = await _booking_for(db_async, receipt["booking"]["id"])
    old_start = (utc_now() + timedelta(days=2)).replace(
        hour=3, minute=30, second=0, microsecond=0
    )
    new_start = old_start + timedelta(hours=1)
    booking.starts_at = booking.blocked_from = old_start
    booking.ends_at = booking.blocked_until = old_start + timedelta(minutes=30)
    await db_async.flush()
    assert (
        await reminders.enqueue_due_reminders(
            db_async, now=old_start - timedelta(hours=1), organisation_id=studio.org_id
        )
        == 1
    )
    await _strip_marks(db_async, studio)
    booking.starts_at = booking.blocked_from = new_start
    booking.ends_at = booking.blocked_until = new_start + timedelta(minutes=30)
    await db_async.commit()

    moment = old_start + timedelta(minutes=15)
    monkeypatch.setattr(reminders, "utc_now", lambda: moment)
    if drain_first:
        await _send(db_async, now=moment)
    assert (
        await reminders.enqueue_due_reminders(
            db_async, now=moment, organisation_id=studio.org_id
        )
        == 1
    )
    await db_async.commit()
    await _send(db_async, now=moment)

    [mail] = [mail for mail in sent if mail["subject"].startswith("Reminder")]
    assert "12:30 AM (Grenada time)" in mail["html_content"]


async def test_the_hourly_job_leaves_an_unmarked_reminder_that_is_right(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """It may have arrived in a try that timed out: a new one would be a second copy."""
    studio, receipt, _ = await _waiting_reminder(db_async, async_client)
    before = (await _strip_marks(db_async, studio)).id
    booking = await _booking_for(db_async, receipt["booking"]["id"])
    queued = await reminders.enqueue_due_reminders(
        db_async,
        now=booking.starts_at - timedelta(minutes=30),
        organisation_id=studio.org_id,
    )
    assert queued == 0
    assert [row.id for row in await _reminders(db_async, studio)] == [before]


async def _strip_marks(db: AsyncSession, studio: Studio) -> outbox.Outbox:
    """The waiting reminder as a server from before the marks queued it."""
    [row] = await _reminders(db, studio)
    row.payload = {
        k: v
        for k, v in row.payload.items()
        if k not in {"written_for", "useless_after"}
    }
    await db.commit()
    await db.refresh(row)
    return row


@pytest.mark.parametrize("case", ["stands", "cancelled", "started", "no time"])
async def test_an_unmarked_reminder_is_checked_again(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    subjects: Callable[[], list[str]],
    monkeypatch: pytest.MonkeyPatch,
    case: str,
) -> None:
    studio, receipt, _ = await _waiting_reminder(db_async, async_client)
    row = await _strip_marks(db_async, studio)
    booking = await _booking_for(db_async, receipt["booking"]["id"])
    if case == "cancelled":
        booking.status = BookingStatus.CANCELLED.value
    elif case == "started":
        starts_at = booking.starts_at
        monkeypatch.setattr(reminders, "utc_now", lambda: starts_at)
    elif case == "no time":
        await db_async.refresh(row)
        row.payload = {**row.payload, "props": {**row.payload["props"], "rows": []}}
    await db_async.commit()

    await _send(db_async)

    # The hourly job does not have to run first.
    assert len(subjects()) == (1 if case == "stands" else 0)
    if case != "stands":
        assert await _reminders(db_async, studio) == []  # its key is free again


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


async def _business_paused(db: AsyncSession, booking: Booking) -> None:
    await db.execute(
        update(BookingProfile)
        .where(BookingProfile.organisation_id == booking.organisation_id)
        .values(paused_at=utc_now())
    )
    await db.commit()


async def _did_not_happen(db: AsyncSession, booking: Booking) -> None:
    booking.status = BookingStatus.CANCELLED.value
    await db.commit()


@pytest.mark.parametrize("change", [None, _stopped, _business_paused, _did_not_happen])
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
