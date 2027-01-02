"""The states of an outgoing email and the steps between them.

``notifications/transitions.py`` is the only writer of a mail's status. These tests
hold its three promises: a final mail never moves again, a mail that used its last
attempt is final, and whether a mail may be sent is decided before the provider is
called. The random walk tries steps in any order.
"""

import dataclasses
import logging
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta, timezone
from typing import Any

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st
from resend.exceptions import ResendError
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import email as email_module
from src import outbox
from src.email_config import email_settings
from src.monitoring import service as monitoring
from src.notifications import (
    dispatch,
    lost_mail,
    outbox_handlers,
    retry,
    service,
    transitions,
    usefulness,
)
from src.notifications.config import notification_settings
from src.notifications.models import (
    Notification,
    NotificationDelivery,
    OutboundEmail,
)
from src.notifications.transitions import MailState
from src.outbox import Outbox
from src.utils.datetime import utc_now
from src.utils.retry_state import RetryTransitionError
from src.worker import outbox_health, retention
from tests.factories import make_user

pytestmark = pytest.mark.usefixtures("production_delivery")

WAITING = {MailState.QUEUED, MailState.RETRYING}
FINAL = {MailState.SENT, MailState.SKIPPED, MailState.GAVE_UP}

STEPS: dict[MailState, Callable[[Any], None]] = {
    MailState.SENT: transitions.mark_sent,
    MailState.SKIPPED: lambda row: transitions.mark_skipped(row, "not wanted"),
    MailState.RETRYING: lambda row: transitions.mark_failed(
        row, "TimeoutError", retry_at=utc_now() + timedelta(minutes=1)
    ),
    MailState.GAVE_UP: lambda row: transitions.mark_failed(
        row, "TimeoutError", retry_at=None
    ),
}


def _mail(**values: Any) -> OutboundEmail:
    return OutboundEmail(
        **{
            "id": uuid.uuid4(),
            "to_email": f"{uuid.uuid4().hex[:12]}@example.test",
            "subject": "Hello",
            "html": "<p>Hello</p>",
            "props": {"link": "secret"},
            "transactional": True,
            "status": "pending",
            "attempts": 0,
            **values,
        }
    )


def _delivery(**values: Any) -> NotificationDelivery:
    return NotificationDelivery(**{"status": "pending", "attempts": 0, **values})


# ── The table ─────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("make", [_mail, _delivery])
@given(steps=st.lists(st.sampled_from(sorted(STEPS)), max_size=8))
@settings(max_examples=300, deadline=None, derandomize=True)
def test_no_order_of_steps_moves_a_final_mail(
    make: Callable[..., Any], steps: list[MailState]
) -> None:
    row = make()
    for step in steps:
        before = transitions.state_of(row)
        stored = (row.status, row.next_retry_at, row.sent_at, row.last_error)
        if before in FINAL:
            assert not transitions.is_waiting(row)
            with pytest.raises(RetryTransitionError):
                transitions.require_waiting(row)
            with pytest.raises(RetryTransitionError):
                STEPS[step](row)
            assert stored == (
                row.status,
                row.next_retry_at,
                row.sent_at,
                row.last_error,
            )
            continue
        transitions.require_waiting(row)
        STEPS[step](row)
        assert transitions.state_of(row) is step
        assert (row.next_retry_at is not None) is (step is MailState.RETRYING)
        assert (row.sent_at is not None) is (step is MailState.SENT)
        if isinstance(row, OutboundEmail):
            kept = step in WAITING
            assert (row.html is not None, bool(row.props)) == (kept, kept)


def test_a_row_that_was_never_saved_counts_as_queued() -> None:
    row = OutboundEmail(to_email="a@example.test", subject="Hello")
    assert transitions.state_of(row) is MailState.QUEUED


def test_an_unknown_word_is_neither_waiting_nor_sendable() -> None:
    row = _mail(status="paused")
    assert not transitions.is_waiting(row)
    with pytest.raises(ValueError, match="paused"):
        transitions.require_waiting(row)


async def test_the_sql_rules_agree_with_the_table(db_async: AsyncSession) -> None:
    later = utc_now() + timedelta(hours=1)
    rows = [
        _mail(status=status, next_retry_at=retry)
        for status in ("pending", "sent", "failed", "skipped")
        for retry in (None, later)
    ]
    db_async.add_all(rows)
    await db_async.flush()
    ours = OutboundEmail.id.in_([row.id for row in rows])

    async def matching(clause: Any) -> set[uuid.UUID]:
        return set(await db_async.scalars(select(OutboundEmail.id).where(ours, clause)))

    assert await matching(transitions.waiting(OutboundEmail)) == {
        row.id for row in rows if transitions.is_waiting(row)
    }
    assert await matching(transitions.final(OutboundEmail)) == {
        row.id for row in rows if transitions.state_of(row) in FINAL
    }
    assert await matching(transitions.gave_up(OutboundEmail)) == {
        row.id for row in rows if transitions.state_of(row) is MailState.GAVE_UP
    }


# ── Checked before the provider is called ─────────────────────────────────────


@pytest.fixture
def email_on(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "noreply@example.test")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")


@pytest.mark.usefixtures("email_on")
@pytest.mark.parametrize("status", ["sent", "skipped", "failed"])
async def test_a_final_mail_never_reaches_the_provider(
    db_async: AsyncSession, status: str
) -> None:
    calls: list[object] = []
    row = _mail(status=status)
    with pytest.raises(RetryTransitionError):
        await dispatch.send_outbound_row(
            db_async, row, attempts=1, sender=lambda **kw: calls.append(kw)
        )
    assert calls == []
    assert row.status == status


# ── The last attempt ──────────────────────────────────────────────────────────


def _down(**_kwargs: object) -> None:
    raise RuntimeError("provider down")


@pytest.mark.usefixtures("email_on")
async def test_an_older_mail_is_given_up_after_its_last_attempt(
    db_async: AsyncSession, caplog: pytest.LogCaptureFixture
) -> None:
    row = _mail(
        status="failed", attempts=2, next_retry_at=utc_now() - timedelta(minutes=1)
    )
    db_async.add(row)
    await db_async.commit()

    await dispatch.process_outbound_emails(
        session=db_async, sender=_down, max_attempts=3, limit=500
    )
    await db_async.refresh(row)
    assert transitions.state_of(row) is MailState.GAVE_UP
    assert (row.attempts, row.last_error) == (3, "Delivery failed: RuntimeError")
    assert (row.html, row.props) == (None, {})
    # Nobody gets this mail any more, so it is an error, without the address.
    [given_up] = [r for r in caplog.records if r.message == dispatch.GAVE_UP_MESSAGE]
    assert given_up.levelno == logging.ERROR
    assert given_up.__dict__["email_id"] == str(row.id)
    assert row.to_email not in caplog.text


@pytest.mark.usefixtures("email_on")
async def test_a_mail_that_used_all_attempts_is_settled_and_not_sent(
    db_async: AsyncSession, caplog: pytest.LogCaptureFixture
) -> None:
    """Rows a server without this table wrote: no attempt left, retry time kept."""
    limit = notification_settings.NOTIFICATIONS_MAX_ATTEMPTS
    past = utc_now() - timedelta(minutes=1)
    old = utc_now() - timedelta(days=200)
    used_up = _mail(
        status="failed",
        attempts=limit,
        next_retry_at=past,
        created_at=old,
        last_error="Delivery failed: TimeoutError",
    )
    one_left = _mail(
        status="failed",
        attempts=limit - 1,
        next_retry_at=utc_now() + timedelta(hours=1),
    )
    db_async.add_all([used_up, one_left])
    await db_async.commit()
    used_up_id = used_up.id
    sent_to: list[str] = []

    def record(**kwargs: Any) -> None:
        sent_to.append(kwargs["email_to"])

    for _run in range(2):
        await dispatch.process_outbound_emails(
            session=db_async, sender=record, limit=500
        )

    # Counted once, in one line, whatever the number of runs. No address in it.
    [settled] = [r for r in caplog.records if r.msg == dispatch.SETTLED_MESSAGE]
    assert settled.levelno == logging.ERROR
    [count, source] = settled.args
    assert count >= 1
    assert source == dispatch.LEGACY_OUTBOUND
    assert used_up.to_email not in caplog.text

    await db_async.refresh(used_up)
    await db_async.refresh(one_left)
    assert used_up.to_email not in sent_to
    assert one_left.to_email not in sent_to
    assert transitions.state_of(used_up) is MailState.GAVE_UP
    assert used_up.last_error == "Delivery failed: TimeoutError"
    assert (used_up.html, used_up.props) == (None, {})
    assert transitions.state_of(one_left) is MailState.RETRYING
    assert one_left.html is not None

    # Final now, so the clean-up may remove it; the waiting one stays.
    await retention.purge_expired(session=db_async)
    left = set(
        await db_async.scalars(
            select(OutboundEmail.id).where(
                OutboundEmail.id.in_([used_up_id, one_left.id])
            )
        )
    )
    assert left == {one_left.id}


async def _notification_mail(
    db: AsyncSession, *, event_key: str = "hr.test", **values: Any
) -> NotificationDelivery:
    user = await make_user(db)
    notice = Notification(
        recipient_user_id=user.id, event_key=event_key, title="T", body="B"
    )
    db.add(notice)
    await db.flush()
    delivery = _delivery(notification_id=notice.id, **values)
    db.add(delivery)
    await db.commit()
    return delivery


@pytest.mark.usefixtures("email_on")
@pytest.mark.parametrize(
    ("key", "limit", "recover"),
    [
        ("gms.warning_changed", 52, True),
        ("gms.warning_changed", 52, False),
        ("hr.test", 11, False),
    ],
)
async def test_notification_outage(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    key: str,
    limit: int,
    recover: bool,
) -> None:
    delivery = await _notification_mail(db_async, event_key=key)
    start = now = delivery.created_at
    monkeypatch.setattr(dispatch, "utc_now", lambda: now)
    provider = _Provider()
    for attempt in range(1, limit + 1):
        back = recover and now >= start + timedelta(hours=11)
        await dispatch.process_due_deliveries(
            session=db_async, sender=provider if back else _down
        )
        assert delivery.attempts == attempt
        if delivery.next_retry_at is None:
            break
        assert await lost_mail.count(db_async, since=start) == 0
        pause = delivery.next_retry_at - now
        assert timedelta(0) < pause <= timedelta(minutes=15 if limit == 52 else 240)
        now = delivery.next_retry_at

    assert await dispatch.process_due_deliveries(session=db_async, sender=_down) == 0
    errors = [r for r in caplog.records if r.levelno >= logging.ERROR]
    assert (
        len(errors) == await lost_mail.count(db_async, since=start) == int(not recover)
    )
    if recover:
        assert len(provider.calls) == 1
        assert transitions.state_of(delivery) is MailState.SENT
        assert now == start + timedelta(hours=11)
    else:
        assert delivery.attempts == limit
        assert transitions.state_of(delivery) is MailState.GAVE_UP
        assert errors[0].msg == dispatch.GAVE_UP_MESSAGE
        assert timedelta(hours=12) <= now - start < timedelta(hours=12, minutes=30)


@pytest.mark.usefixtures("email_on")
async def test_a_notification_email_given_up_shows_in_the_monitor(
    db_async: AsyncSession,
) -> None:
    limit = notification_settings.NOTIFICATIONS_MAX_ATTEMPTS
    before = await monitoring.email_backlog(db_async, now=utc_now())
    delivery = await _notification_mail(
        db_async,
        status="failed",
        attempts=limit - 1,
        next_retry_at=utc_now() - timedelta(minutes=1),
    )
    # Refused at the first try: a wrong address, not a fault of ours.
    await _notification_mail(db_async, status="failed", attempts=1)

    await dispatch.process_due_deliveries(session=db_async, sender=_down, limit=500)

    await db_async.refresh(delivery)
    assert transitions.state_of(delivery) is MailState.GAVE_UP
    after = await monitoring.email_backlog(db_async, now=utc_now())
    assert after.dead_last_window == before.dead_last_window + 1


@pytest.mark.usefixtures("email_on")
async def test_an_old_used_up_notification_email_is_settled_without_an_alarm(
    db_async: AsyncSession,
) -> None:
    before = await monitoring.email_backlog(db_async, now=utc_now())
    long_ago = utc_now() - timedelta(days=60)
    delivery = await _notification_mail(
        db_async,
        status="failed",
        attempts=notification_settings.NOTIFICATIONS_MAX_ATTEMPTS,
        next_retry_at=long_ago,
        updated_at=long_ago,
    )
    calls: list[object] = []

    await dispatch.process_due_deliveries(
        session=db_async, sender=lambda **kw: calls.append(kw), limit=500
    )

    await db_async.refresh(delivery)
    assert transitions.state_of(delivery) is MailState.GAVE_UP
    assert (delivery.updated_at, calls) == (long_ago, [])
    after = await monitoring.email_backlog(db_async, now=utc_now())
    assert after.dead_last_window == before.dead_last_window


# ── A crash between "the provider accepted it" and "saved as sent" ─────────────


class _Provider:
    """Keeps the key of each accepted mail and drops a repeat, as Resend does."""

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.inbox: list[str] = []

    def __call__(self, **kwargs: Any) -> None:
        key = kwargs["idempotency_key"]
        if key not in self.calls:
            self.inbox.append(kwargs["email_to"])
        self.calls.append(key)


@pytest.mark.usefixtures("email_on")
@pytest.mark.parametrize("path", ["outbox", "older drain"])
async def test_a_crash_after_the_send_asks_again_with_the_same_key(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, path: str
) -> None:
    """What happens today, not what we want: the provider is called TWICE.

    The row still says pending after the crash, so the next run sends the mail again.
    Only the key, the same both times, stops a second copy. Resend keeps a key for a
    limited time and a plain SMTP server knows none: there the person gets two."""
    provider = _Provider()
    if path == "outbox":
        row = service.enqueue_email(
            session=db_async,
            to_email=f"{uuid.uuid4().hex[:12]}@example.test",
            subject="Hello",
            transactional=True,
            html="<p>Hello</p>",
        )
        await db_async.commit()
        topic = f"test.{uuid.uuid4().hex[:12]}"
        monkeypatch.setitem(outbox._HANDLERS, topic, outbox_handlers.deliver_email)
        await db_async.execute(
            update(Outbox)
            .where(Outbox.dedupe_key == str(row.id))
            .values(topic=topic, next_attempt_at=utc_now())
        )
        await db_async.commit()
        monkeypatch.setattr(email_module, "send_email", provider)
    else:
        row = _mail()
        db_async.add(row)
        await db_async.commit()
    row_id, address = row.id, row.to_email

    async def run() -> None:
        if path == "outbox":
            await outbox.drain(db_async, only_topics=[topic])
        else:
            await dispatch.process_outbound_emails(
                session=db_async, sender=provider, limit=1
            )

    commit = db_async.commit

    async def die() -> None:
        # A lost process: nothing after the send is written, not even the failure.
        raise KeyboardInterrupt

    monkeypatch.setattr(db_async, "commit", die)
    with pytest.raises(KeyboardInterrupt):
        await run()
    monkeypatch.setattr(db_async, "commit", commit)
    await db_async.rollback()

    saved = await db_async.get_one(OutboundEmail, row_id, populate_existing=True)
    assert transitions.state_of(saved) is MailState.QUEUED
    assert provider.inbox == [address]

    await run()
    saved = await db_async.get_one(OutboundEmail, row_id, populate_existing=True)
    assert transitions.state_of(saved) is MailState.SENT
    assert provider.calls == [f"outbound-email/{row_id}"] * 2
    assert provider.inbox == [address]


# ── A mail that comes too late ────────────────────────────────────────────────


async def _outbox_mail(
    db: AsyncSession, monkeypatch: pytest.MonkeyPatch, path: str, **values: Any
) -> tuple[str, str]:
    """One mail on a private topic: ``(topic, address)``."""
    topic = f"test.{uuid.uuid4().hex[:12]}"
    address = f"{uuid.uuid4().hex[:12]}@example.test"
    if path == "deliver":
        key = str(
            service.enqueue_email(
                session=db,
                to_email=address,
                subject="Hello",
                transactional=True,
                html="<p>Hello</p>",
                **values,
            ).id
        )
    else:
        key = uuid.uuid4().hex
        await outbox_handlers.enqueue_email(
            db,
            to_email=address,
            subject="Hello",
            transactional=True,
            html="<p>Hello</p>",
            dedupe_key=key,
            **values,
        )
    await db.commit()
    handler = (
        outbox_handlers.deliver_email
        if path == "deliver"
        else outbox_handlers.send_email
    )
    monkeypatch.setitem(outbox._HANDLERS, topic, handler)
    await db.execute(
        update(Outbox)
        .where(Outbox.dedupe_key == key)
        .values(topic=topic, next_attempt_at=utc_now())
    )
    await db.commit()
    return topic, address


@pytest.mark.usefixtures("email_on")
@pytest.mark.parametrize("path", ["deliver", "send"])
async def test_a_mail_is_not_sent_once_it_is_useless(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    path: str,
) -> None:
    provider = _Provider()
    monkeypatch.setattr(email_module, "send_email", provider)
    before = await monitoring.email_backlog(db_async, now=utc_now())
    past = datetime.now(UTC) - timedelta(seconds=1)
    late_topic, late = await _outbox_mail(
        db_async, monkeypatch, path, useless_after=past
    )
    good_topic, good = await _outbox_mail(
        db_async, monkeypatch, path, useless_after=past + timedelta(minutes=5)
    )

    assert await outbox.drain(db_async, only_topics=[late_topic, good_topic]) == 2

    assert provider.inbox == [good]
    row = await db_async.scalar(
        select(OutboundEmail).where(OutboundEmail.to_email == late)
    )
    assert row is not None
    assert transitions.state_of(row) is MailState.GAVE_UP
    assert (row.last_error, row.attempts) == (dispatch.TOO_LATE_ERROR, 1)
    assert (row.html, row.props) == (None, {})
    # Its outbox message is done, and the monitor still counts it as lost.
    after = await monitoring.email_backlog(db_async, now=utc_now())
    assert after.dead_last_hour == before.dead_last_hour + 1
    # The person did not get it, so it is an error, without the address.
    [logged] = [r for r in caplog.records if r.msg == dispatch.TOO_LATE_MESSAGE]
    assert logged.levelno == logging.ERROR
    assert late not in caplog.text


@pytest.mark.usefixtures("email_on")
async def test_a_mail_an_older_server_queued_has_no_time_and_is_sent(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    provider = _Provider()
    monkeypatch.setattr(email_module, "send_email", provider)
    topic, address = await _outbox_mail(db_async, monkeypatch, "deliver")
    message = await db_async.scalar(select(Outbox).where(Outbox.topic == topic))
    assert message is not None
    message.payload = {"outbound_email_id": message.payload["outbound_email_id"]}
    message.created_at = utc_now() - timedelta(days=9)
    await db_async.commit()

    await outbox.drain(db_async, only_topics=[topic])

    assert provider.inbox == [address]


def test_the_time_a_mail_stays_useful() -> None:
    start = datetime(2026, 12, 24, 12, 0, tzinfo=UTC).replace(tzinfo=None)

    def limit(**values: Any) -> datetime | None:
        given = {"useless_after": None, "template": None, "run_at": start, **values}
        return usefulness.from_payload(usefulness.in_payload(**given))

    # A day, counted from the planned time and not from the moment of queueing.
    assert limit() == start + timedelta(hours=24)
    assert limit(useless_after=start) == start
    grenada = timezone(timedelta(hours=-4))
    assert limit(useless_after=datetime(2026, 12, 24, 8, 0, tzinfo=grenada)) == start
    # A warning is asked for by its own check, and never dropped on a clock.
    assert limit(template="cap-alert") is None
    for unreadable in ({}, {"useless_after": None}, {"useless_after": "soon"}):
        assert usefulness.from_payload(unreadable) is None


@pytest.mark.usefixtures("email_on")
async def test_a_notification_email_is_not_sent_a_day_late(
    db_async: AsyncSession,
) -> None:
    before = await monitoring.email_backlog(db_async, now=utc_now())
    then = utc_now() - usefulness.DEFAULT - timedelta(minutes=5)
    late = await _notification_mail(db_async, created_at=then, updated_at=then)
    fresh = await _notification_mail(db_async)
    provider = _Provider()

    await dispatch.process_due_deliveries(session=db_async, sender=provider, limit=500)

    await db_async.refresh(late)
    await db_async.refresh(fresh)
    assert transitions.state_of(late) is MailState.GAVE_UP
    assert late.last_error == dispatch.TOO_LATE_ERROR
    assert transitions.state_of(fresh) is MailState.SENT
    assert f"notification-delivery/{late.id}" not in provider.calls
    # Lost five minutes ago. One lost long before it is settled is no new loss.
    after = await monitoring.email_backlog(db_async, now=utc_now())
    assert after.dead_last_window == before.dead_last_window + 1
    assert after.dead_last_hour == before.dead_last_hour + 1
    old = await _notification_mail(
        db_async, created_at=then - timedelta(days=3), updated_at=then
    )
    await dispatch.process_due_deliveries(session=db_async, sender=provider, limit=500)
    await db_async.refresh(old)
    assert old.last_error == dispatch.TOO_LATE_ERROR
    assert await monitoring.email_backlog(db_async, now=utc_now()) == after


# ── A mail whose queue message is gone ────────────────────────────────────────


async def _queued_mail(db: AsyncSession) -> tuple[OutboundEmail, Outbox]:
    row = service.enqueue_email(
        session=db,
        to_email=f"{uuid.uuid4().hex[:12]}@example.test",
        subject="Hello",
        transactional=True,
        html="<p>Hello</p>",
    )
    await db.commit()
    message = await db.scalar(
        select(Outbox).where(
            Outbox.topic == service.EMAIL_DELIVER, Outbox.dedupe_key == str(row.id)
        )
    )
    assert message is not None
    return row, message


@pytest.mark.usefixtures("email_on")
async def test_a_mail_left_pending_by_a_dead_message_is_given_up_at_once(
    db_async: AsyncSession, caplog: pytest.LogCaptureFixture
) -> None:
    """The step that settles the mail of a dead message failed. Without a second look
    the mail stays pending, and goes out weeks later once the message is purged."""
    stranded, message = await _queued_mail(db_async)
    waiting, _live = await _queued_mail(db_async)
    message.status = "dead"
    message.attempts = 5
    message.last_error = "TimeoutError"
    await db_async.commit()
    provider = _Provider()

    for _run in range(2):
        await dispatch.process_outbound_emails(
            session=db_async, sender=provider, limit=500
        )

    await db_async.refresh(stranded)
    await db_async.refresh(waiting)
    assert transitions.state_of(stranded) is MailState.GAVE_UP
    assert stranded.last_error == "Delivery failed: TimeoutError"
    # The tries are the message's: one of them may have arrived (``sends.never_left``).
    assert (stranded.attempts, stranded.html) == (5, None)
    assert transitions.state_of(waiting) is MailState.QUEUED
    [logged] = [r for r in caplog.records if r.msg == dispatch.STRANDED_MESSAGE]
    assert logged.levelno == logging.ERROR
    assert stranded.to_email not in caplog.text

    # The message is purged after 30 days: still nothing to send.
    await db_async.delete(message)
    await db_async.commit()
    await dispatch.process_outbound_emails(session=db_async, sender=provider, limit=500)
    assert stranded.to_email not in provider.inbox
    assert waiting.to_email not in provider.inbox


@pytest.mark.usefixtures("email_on")
@pytest.mark.parametrize("status", ["pending", "failed"])
async def test_a_mail_without_a_message_is_only_sent_while_it_is_fresh(
    db_async: AsyncSession, status: str
) -> None:
    now = utc_now()
    retry = now - timedelta(minutes=1) if status == "failed" else None
    limit = usefulness.DEFAULT
    fresh = _mail(
        status=status,
        next_retry_at=retry,
        created_at=now - limit + timedelta(minutes=5),
    )
    late = _mail(
        status=status,
        next_retry_at=retry,
        created_at=now - limit - timedelta(minutes=5),
    )
    db_async.add_all([fresh, late])
    await db_async.commit()
    provider = _Provider()

    await dispatch.process_outbound_emails(session=db_async, sender=provider, limit=500)

    await db_async.refresh(fresh)
    await db_async.refresh(late)
    assert transitions.state_of(fresh) is MailState.SENT
    assert transitions.state_of(late) is MailState.GAVE_UP
    assert late.last_error == dispatch.TOO_LATE_ERROR
    assert late.to_email not in provider.inbox


# ── A long provider outage ────────────────────────────────────────────────────


def _pauses(policy: outbox.RetryPolicy) -> list[int]:
    return [
        outbox.retry_delay_seconds(attempt, policy.max_pause_seconds)
        for attempt in range(1, policy.max_attempts)
    ]


@pytest.mark.parametrize("policy", [retry.ORDINARY, retry.URGENT])
def test_a_mail_is_tried_for_about_twelve_hours_and_never_a_day(
    policy: outbox.RetryPolicy,
) -> None:
    """Resend forgets a key after 24 hours. A try that timed out may have been accepted,
    so a later one than that could reach the person twice."""
    whole = timedelta(seconds=sum(_pauses(policy)))
    assert timedelta(hours=11, minutes=30) <= whole <= timedelta(hours=12, minutes=30)
    # With the free retries of a throttled warning on top.
    assert whole + outbox._WARNING_FREE_RETRY < timedelta(hours=24)
    assert _pauses(policy) == sorted(_pauses(policy))


def test_both_drains_try_ordinary_mail_equally_often() -> None:
    assert (
        retry.ORDINARY.max_attempts == notification_settings.NOTIFICATIONS_MAX_ATTEMPTS
    )


def test_the_mail_topics_use_the_long_rule_and_other_topics_do_not() -> None:
    payload = {"useless_after": "2026-12-24T12:00:00"}
    for topic in ("email.send", "email.deliver"):
        message = outbox.OutboxMessage(uuid.uuid4(), None, topic, payload, "k", 0)
        for rank in (outbox.WARNING, outbox.ACCOUNT):
            assert outbox._retry_policy(message, rank).max_pause_seconds == 900
        ordinary = outbox._retry_policy(message, outbox.ORDINARY)
        assert ordinary.max_pause_seconds == 4 * 3600
        assert ordinary.until == usefulness.from_payload(payload)
    other = outbox.OutboxMessage(uuid.uuid4(), None, "webhook.deliver", {}, "k", 0)
    assert outbox._retry_policy(other, outbox.ORDINARY) == outbox.RetryPolicy()


def _outage(**_kwargs: object) -> None:
    raise ResendError(500, "HttpClientError", "timed out", "")


async def _drain_until_settled(
    db: AsyncSession, topic: str, *, recovered_after: timedelta | None, provider: Any
) -> tuple[Outbox, int]:
    """Run the drain at each planned time. Returns the message and the failed tries."""
    message = await db.scalar(select(Outbox).where(Outbox.topic == topic))
    assert message is not None
    start = message.next_attempt_at
    failed = 0
    while message.status == "pending":
        moment = message.next_attempt_at
        back = recovered_after is not None and moment - start >= recovered_after
        with pytest.MonkeyPatch.context() as patch:
            patch.setattr(email_module, "send_email", provider if back else _outage)
            await outbox.drain(db, now=moment, only_topics=[topic])
        await db.refresh(message)
        failed += not back
        assert failed <= 60
    return message, failed


@pytest.mark.usefixtures("email_on")
async def test_a_mail_outlives_an_outage_of_hours(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    provider = _Provider()
    topic, address = await _outbox_mail(db_async, monkeypatch, "deliver")
    monkeypatch.setitem(outbox._RETRY_RULES, topic, retry.rule)

    message, failed = await _drain_until_settled(
        db_async, topic, recovered_after=timedelta(hours=6), provider=provider
    )

    assert (message.status, failed) == ("done", 9)
    assert provider.inbox == [address]


@pytest.mark.usefixtures("email_on")
async def test_an_outage_past_the_useful_time_ends_the_tries(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    topic, address = await _outbox_mail(
        db_async,
        monkeypatch,
        "deliver",
        useless_after=datetime.now(UTC) + timedelta(minutes=10),
    )
    monkeypatch.setitem(outbox._RETRY_RULES, topic, retry.rule)
    monkeypatch.setitem(
        outbox._DEAD_HANDLERS, topic, outbox_handlers._email_deliver_dead
    )

    message, failed = await _drain_until_settled(
        db_async, topic, recovered_after=None, provider=None
    )

    # Tried at 0, 1, 3 and 7 minutes, then once more half way to the end.
    assert (message.status, failed) == ("dead", 5)
    row = await db_async.scalar(
        select(OutboundEmail).where(OutboundEmail.to_email == address)
    )
    assert row is not None
    assert transitions.state_of(row) is MailState.GAVE_UP


@pytest.mark.usefixtures("email_on")
async def test_a_run_stops_asking_a_provider_that_is_down(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    topics = [
        (await _outbox_mail(db_async, monkeypatch, "deliver"))[0] for _ in range(5)
    ]
    # The strikes count for the mail topics only.
    renamed = {topic: f"email.{topic}" for topic in topics}
    for topic, name in renamed.items():
        monkeypatch.setitem(outbox._HANDLERS, name, outbox._HANDLERS[topic])
        await db_async.execute(
            update(Outbox).where(Outbox.topic == topic).values(topic=name)
        )
    await db_async.commit()
    monkeypatch.setattr(email_module, "send_email", _outage)

    await outbox.drain(db_async, only_topics=list(renamed.values()))

    attempts = (
        await db_async.scalars(
            select(Outbox.attempts).where(Outbox.topic.in_(renamed.values()))
        )
    ).all()
    assert sorted(attempts) == [0, 0, 1, 1, 1]


@pytest.mark.usefixtures("email_on")
async def test_the_notification_drain_stops_asking_a_provider_that_is_down(
    db_async: AsyncSession,
) -> None:
    old = utc_now() - timedelta(hours=1)
    rows = [await _notification_mail(db_async, created_at=old) for _ in range(5)]

    handled = await dispatch.process_due_deliveries(
        session=db_async, sender=_outage, limit=500
    )

    assert handled == 3
    for row in rows:
        await db_async.refresh(row)
        assert transitions.is_waiting(row)
    assert sorted(row.attempts for row in rows) == [0, 0, 1, 1, 1]


@pytest.mark.usefixtures("email_on")
async def test_no_try_is_planned_after_a_notification_email_is_useless(
    db_async: AsyncSession,
) -> None:
    delivery = await _notification_mail(
        db_async,
        status="failed",
        attempts=8,
        created_at=utc_now() - timedelta(hours=23, minutes=59),
        next_retry_at=utc_now() - timedelta(minutes=1),
    )
    await dispatch.process_due_deliveries(session=db_async, sender=_outage, limit=500)
    await db_async.refresh(delivery)
    # Less than a minute is left of the day this mail is useful.
    assert transitions.state_of(delivery) is MailState.GAVE_UP
    # With attempts left, so the monitor needs the reason to count it as lost.
    assert delivery.last_error == dispatch.TOO_LATE_ERROR


@pytest.mark.usefixtures("email_on")
async def test_no_try_comes_after_the_provider_forgot_the_key(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A digest is useful for three days, but its first try may have been accepted. The
    worker then stands still for a day: a second try could be a second copy."""
    provider = _Provider()
    topic, address = await _outbox_mail(
        db_async,
        monkeypatch,
        "deliver",
        useless_after=datetime.now(UTC) + timedelta(days=3),
    )
    monkeypatch.setitem(outbox._RETRY_RULES, topic, retry.rule)
    monkeypatch.setattr(email_module, "send_email", _outage)
    await outbox.drain(db_async, only_topics=[topic])
    message = await db_async.scalar(select(Outbox).where(Outbox.topic == topic))
    assert message is not None
    last = usefulness.from_payload(message.payload)
    assert last is not None
    assert timedelta(hours=22) < last - utc_now() <= retry.KEY_WINDOW

    monkeypatch.setattr(email_module, "send_email", provider)
    later = last + timedelta(hours=2)
    monkeypatch.setattr(dispatch, "utc_now", lambda: later)
    await outbox.drain(db_async, now=later, only_topics=[topic])

    assert provider.inbox == []
    row = await db_async.scalar(
        select(OutboundEmail).where(OutboundEmail.to_email == address)
    )
    assert row is not None
    assert row.last_error == dispatch.TOO_LATE_ERROR


@pytest.mark.usefixtures("email_on")
async def test_a_crash_after_acceptance_keeps_the_retry_cutoff(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    provider = _Provider()
    topic, address = await _outbox_mail(
        db_async, monkeypatch, "deliver", useless_after=utc_now() + timedelta(days=3)
    )
    monkeypatch.setitem(outbox._RETRY_RULES, topic, retry.rule)
    monkeypatch.setattr(email_module, "send_email", provider)
    handler = outbox._HANDLERS[topic]

    async def die(session: AsyncSession, message: outbox.OutboxMessage) -> None:
        await handler(session, message)
        raise KeyboardInterrupt

    with monkeypatch.context() as patch:
        patch.setitem(outbox._HANDLERS, topic, die)
        with pytest.raises(KeyboardInterrupt):
            await outbox.drain(db_async, only_topics=[topic])
    await db_async.rollback()
    assert provider.inbox == [address]
    assert len(provider.calls) == 1

    later = utc_now() + timedelta(hours=25)
    monkeypatch.setattr(dispatch, "utc_now", lambda: later)
    await outbox.drain(db_async, now=later, only_topics=[topic])
    assert len(provider.calls) == 1
    row = await db_async.scalar(
        select(OutboundEmail).where(OutboundEmail.to_email == address)
    )
    assert row is not None
    assert row.last_error == dispatch.TOO_LATE_ERROR


def test_a_warning_gets_no_last_moment_from_a_failure() -> None:
    message = outbox.OutboxMessage(uuid.uuid4(), None, "email.deliver", {}, "k", 0)
    policy = retry.rule(message, outbox.WARNING)
    assert (policy.until, policy.remember) == (None, {})


def test_the_pauses_use_the_time_before_the_end() -> None:
    start = utc_now()
    policy = dataclasses.replace(retry.ORDINARY, until=start + timedelta(hours=2))
    tries = [start]
    while (moment := policy.next_try(len(tries), tries[-1])) is not None:
        tries.append(moment)
    assert policy.until is not None
    assert tries[-1] < policy.until
    assert policy.until - tries[-1] <= timedelta(minutes=10)


# ── What the monitor makes of a mail that waits ───────────────────────────────


@pytest.mark.usefixtures("email_on")
async def test_a_mail_waiting_for_its_planned_try_is_not_overdue(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The pauses grow to hours and the monitor allows 30 minutes: it counts from the
    planned time, so only a try that did not happen makes a mail overdue."""
    monkeypatch.setattr(email_module, "send_email", _outage)
    row, message = await _queued_mail(db_async)
    topics = [service.EMAIL_DELIVER]
    # Other tests leave due mail behind; only this one is looked at.
    await db_async.execute(
        update(Outbox)
        .where(Outbox.topic.in_(topics), Outbox.id != message.id)
        .values(status="done")
    )
    await db_async.commit()
    quiet = (await monitoring.email_backlog(db_async, now=utc_now())).stale_pending
    pauses = []
    while message.status == "pending":
        moment = message.next_attempt_at
        await outbox.drain(db_async, now=moment, only_topics=topics)
        await db_async.refresh(message)
        if message.status != "pending":
            break
        planned = message.next_attempt_at
        pauses.append(planned - moment)
        for late, overdue in ((timedelta(0), 0), (timedelta(minutes=31), 1)):
            backlog = await monitoring.email_backlog(db_async, now=planned + late)
            worker = await outbox_health.platform_backlog(
                db_async,
                stale_after=timedelta(minutes=30),
                dead_window=timedelta(hours=24),
                now=planned + late,
                only_topics=topics,
            )
            assert backlog.stale_pending == quiet + overdue
            assert worker.stale_pending == overdue

    assert max(pauses) == timedelta(hours=4)
    await db_async.refresh(row)
    assert transitions.state_of(row) is MailState.GAVE_UP


@pytest.mark.usefixtures("email_on")
async def test_notification_limits_in_one_batch(
    db_async: AsyncSession, caplog: pytest.LogCaptureFixture
) -> None:
    since = utc_now()
    urgent = "gms.warning_changed"
    due = {"status": "failed", "next_retry_at": since}
    ordinary = await _notification_mail(db_async, attempts=11, **due)
    waiting = await _notification_mail(db_async, event_key=urgent, attempts=11, **due)
    exhausted = await _notification_mail(db_async, event_key=urgent, attempts=52, **due)
    # A permanent refusal before the last urgent try is not a lost mail.
    await _notification_mail(
        db_async, event_key=urgent, status="failed", attempts=11, last_error="Refused"
    )
    provider = _Provider()
    assert await dispatch.process_due_deliveries(session=db_async, sender=provider) == 1
    assert provider.calls == [f"notification-delivery/{waiting.id}"]
    assert transitions.state_of(ordinary) is MailState.GAVE_UP
    assert transitions.state_of(exhausted) is MailState.GAVE_UP
    assert await lost_mail.count(db_async, since=since) == 2
    [settled] = [r for r in caplog.records if r.msg == dispatch.SETTLED_MESSAGE]
    assert settled.args == (2, dispatch.NOTIFICATION_DELIVERY)


@pytest.mark.usefixtures("email_on")
@pytest.mark.parametrize("key", ["hr.test", "gms.warning_changed"])
async def test_notification_stops_at_one_day(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, key: str
) -> None:
    delivery = await _notification_mail(db_async, event_key=key)
    end = delivery.created_at + timedelta(days=1)
    monkeypatch.setattr(dispatch, "utc_now", lambda: end)
    provider = _Provider()
    await dispatch.process_due_deliveries(session=db_async, sender=provider)
    assert not provider.calls
    assert delivery.last_error == dispatch.TOO_LATE_ERROR


@pytest.mark.usefixtures("email_on")
async def test_explicit_notification_attempt_limit_overrides_both_policies(
    db_async: AsyncSession,
) -> None:
    urgent = await _notification_mail(db_async, event_key="gms.warning_changed")
    ordinary = await _notification_mail(db_async)
    assert (
        await dispatch.process_due_deliveries(
            session=db_async, sender=_down, max_attempts=1
        )
        == 2
    )
    for delivery in (urgent, ordinary):
        assert delivery.attempts == 1
        assert transitions.state_of(delivery) is MailState.GAVE_UP
