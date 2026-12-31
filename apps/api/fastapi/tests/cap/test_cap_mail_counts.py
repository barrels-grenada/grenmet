"""What happens to a warning's mail after the job succeeds."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import recipients
from src.auth.models import RoleAssignmentScope, User
from src.cap import channel_status, delivery, gms_sweeps
from src.cap.models import CapAlert, CapJobEvent, CapJobStatus, CapScope, CapStatus
from src.cap.schemas import CapDeliveryChannelPublic
from src.exceptions import AppException
from src.notifications import gms
from src.notifications.models import Notification, OutboundEmail
from src.outbox import Outbox
from src.utils.datetime import utc_now
from tests.cap.test_cap_channels import _run, _subscriber
from tests.cap.test_dispatch import _add_published_alert
from tests.factories import assign_role, make_role_with_permission, make_user

pytestmark = pytest.mark.usefixtures("production_delivery")


def _job(alert: CapAlert, queued: int, now: datetime) -> CapJobEvent:
    return CapJobEvent(
        alert_id=alert.id,
        kind="publish.email",
        status=CapJobStatus.SUCCEEDED,
        result={"queued": queued},
        created_at=now,
        updated_at=now,
    )


def _mail(named: str, outcome: str, now: datetime) -> OutboundEmail:
    return OutboundEmail(
        id=uuid.uuid4(),
        to_email="subscriber@example.test",
        subject="Private subject",
        dedupe_key=f"{named}:{uuid.uuid4()}",
        status="failed" if outcome == "retry" else outcome,
        created_at=now,
        sent_at=now if outcome == "sent" else None,
        next_retry_at=now + timedelta(minutes=5) if outcome == "retry" else None,
        last_error="Delivery failed: MailError" if outcome == "failed" else None,
    )


def _named(alert: CapAlert) -> str:
    """What ``publish/email_channel.py`` puts before the reader."""
    return f"cap-mail:{alert.id}"


def _named_before(identifier: str) -> str:
    """The same before #4836; such mails stay in the log for 90 days."""
    return f"cap-alert:{identifier}"


async def _email(db: AsyncSession, alert: CapAlert) -> CapDeliveryChannelPublic:
    view = await delivery.get_delivery(
        session=db, current_user=await make_user(db, superuser=True), alert_id=alert.id
    )
    assert all(row.recipients is None for row in view.channels if row.key != "email")
    return next(row for row in view.channels if row.key == "email")


@pytest.mark.parametrize(
    ("outcomes", "status", "counts"),
    [
        (("sent", "pending", "failed", "retry"), "running", (2, 1, 1, 0)),
        (("retry",), "running", (1, 0, 0, 0)),
        (("sent", "failed"), "succeeded", (0, 1, 1, 0)),
        (("sent",), "succeeded", (0, 1, 0, 0)),
        (("failed", "skipped"), "failed", (0, 0, 1, 1)),
        (("skipped",), "skipped", (0, 0, 0, 1)),
        ((), "succeeded", (0, 0, 0, 0)),
    ],
)
async def test_email_outcomes(
    db_async: AsyncSession,
    outcomes: tuple[str, ...],
    status: str,
    counts: tuple[int, int, int, int],
) -> None:
    alert = await _add_published_alert(db_async)
    now = utc_now()
    db_async.add(_job(alert, len(outcomes), now))
    db_async.add_all(_mail(_named(alert), outcome, now) for outcome in outcomes)
    await db_async.commit()

    row = await _email(db_async, alert)
    assert row.status == status
    assert row.updated_at == now
    assert row.last_error_class == ("MailError" if "failed" in outcomes else None)
    result = row.recipients
    assert result is not None
    assert (result.waiting, result.accepted, result.failed, result.skipped) == counts


async def test_the_mails_the_email_job_queued_are_the_ones_counted(
    db_async: AsyncSession,
) -> None:
    """Through the real job: whoever renames the mails has to change the count too."""
    readers = [await _subscriber(db_async) for _ in range(2)]
    alert = await _add_published_alert(db_async)
    job = await _run(db_async, alert, "publish.email")
    assert job.status == CapJobStatus.SUCCEEDED
    queued = (await _email(db_async, alert)).recipients
    assert queued is not None
    assert queued.waiting >= len(readers)

    now = utc_now()
    await db_async.execute(
        update(OutboundEmail)
        .where(OutboundEmail.dedupe_key.startswith(f"{_named(alert)}:"))
        .values(status="sent", sent_at=now)
    )
    await db_async.commit()
    row = await _email(db_async, alert)
    assert row.status == "succeeded"
    assert row.recipients is not None
    assert (row.recipients.waiting, row.recipients.accepted) == (0, queued.waiting)


async def test_mails_named_the_way_before_are_still_counted(
    db_async: AsyncSession,
) -> None:
    alert = await _add_published_alert(db_async)
    # Another warning whose identifier looks like the id of the first one.
    other = await _add_published_alert(db_async)
    other.identifier = str(alert.id)
    now = utc_now()
    db_async.add_all(
        [
            _job(alert, 3, now),
            _job(other, 1, now),
            _mail(_named_before(alert.identifier), "sent", now),
            _mail(_named_before(alert.identifier), "failed", now),
            _mail(_named(alert), "sent", now),
            _mail(_named_before(other.identifier), "failed", now),
        ]
    )
    await db_async.commit()

    counted = (await _email(db_async, alert)).recipients
    assert counted is not None
    assert (counted.accepted, counted.failed) == (2, 1)
    counted = (await _email(db_async, other)).recipients
    assert counted is not None
    assert (counted.accepted, counted.failed) == (0, 1)
    view = await channel_status.get_channel_status(
        session=db_async, current_user=await make_user(db_async, superuser=True)
    )
    email = next(channel for channel in view.channels if channel.key == "email")
    assert email.last_success_at == now


async def test_held_mails_are_counted_under_both_names(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A mail skipped for another reason is no hold."""
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", "staging")
    alert = await _add_published_alert(db_async)
    now = utc_now()
    mails = [
        _mail(_named(alert), "skipped", now),
        _mail(_named_before(alert.identifier), "skipped", now),
        _mail(_named_before(alert.identifier), "skipped", now),
    ]
    for mail in mails[:2]:
        mail.last_error = recipients.HELD
    mails[2].last_error = "Address is on the suppression list"
    job = _job(alert, 3, now)
    job.result = {"queued": 3, "subscribers": 3}
    db_async.add_all([job, *mails])
    await db_async.commit()

    row = await _email(db_async, alert)
    assert row.label == "Email (Held: test environment, 2 of 3)"
    assert row.status == "skipped"
    assert row.recipients is not None
    assert row.recipients.skipped == 3


async def test_literal_identifier_and_retention(db_async: AsyncSession) -> None:
    alert = await _add_published_alert(db_async)
    other = await _add_published_alert(db_async)
    alert.identifier = "urn:storm%_1"
    other.identifier = "urn:storm%_1:next"
    now = utc_now()
    db_async.add_all(
        [
            _job(alert, 2, now - timedelta(days=91)),
            _job(other, 1, now),
            _mail(_named_before("urn:stormXY1"), "failed", now),
            _mail(_named_before(other.identifier), "sent", now),
        ]
    )
    await db_async.commit()

    old = await _email(db_async, alert)
    assert old.recipients is None
    assert old.status == "succeeded"
    new = await _email(db_async, other)
    assert new.recipients is not None
    assert new.recipients.accepted == 1
    assert new.recipients.failed == 0


async def test_latest_mail_times_and_safe_error_class(db_async: AsyncSession) -> None:
    alert = await _add_published_alert(db_async)
    now = utc_now()
    earlier = now - timedelta(minutes=5)
    first = _mail(_named(alert), "failed", earlier)
    second = _mail(_named(alert), "failed", earlier + timedelta(seconds=1))
    first.last_error = "Delivery failed: TimeoutError"
    # The first mail finished last.
    db_async.add_all(
        [
            _job(alert, 4, earlier),
            # A job that failed earlier: the later failure is the one shown.
            CapJobEvent(
                alert_id=alert.id,
                kind="publish.email",
                status=CapJobStatus.FAILED,
                result={"error_class": "PublishError"},
                created_at=earlier - timedelta(minutes=5),
                updated_at=earlier - timedelta(minutes=5),
            ),
            first,
            second,
            Outbox(
                topic="email.deliver",
                dedupe_key=str(first.id),
                status="dead",
                updated_at=now,
            ),
            Outbox(
                topic="email.deliver",
                dedupe_key=str(second.id),
                status="done",
                updated_at=now - timedelta(minutes=1),
            ),
            _mail(_named(alert), "sent", now),
            _mail(_named(alert), "retry", now),
        ]
    )
    await db_async.commit()

    row = await _email(db_async, alert)
    assert row.updated_at == now
    assert row.last_error_class == "TimeoutError"
    view = await channel_status.get_channel_status(
        session=db_async, current_user=await make_user(db_async, superuser=True)
    )
    email = next(channel for channel in view.channels if channel.key == "email")
    assert email.last_success_at == now
    assert email.last_failure_at == now
    assert email.last_error_class == "TimeoutError"

    first.last_error = "Delivery failed: rejected subscriber@example.test"
    await db_async.commit()
    row = await _email(db_async, alert)
    assert row.last_error_class == "Unknown"
    assert "example.test" not in row.model_dump_json()
    assert "rejected" not in row.model_dump_json()
    assert "Private subject" not in row.model_dump_json()


async def test_final_mail_failure_cannot_retry_the_job(db_async: AsyncSession) -> None:
    alert = await _add_published_alert(db_async)
    now = utc_now()
    db_async.add_all([_job(alert, 1, now), _mail(_named(alert), "failed", now)])
    await db_async.commit()
    assert (await _email(db_async, alert)).status == "failed"
    user = await make_user(db_async, superuser=True)
    with pytest.raises(AppException) as refused:
        await delivery.retry_channel(
            session=db_async, current_user=user, alert_id=alert.id, channel="email"
        )
    assert refused.value.status_code == 409


async def _sender(db: AsyncSession) -> User:
    """Somebody who is told when a warning's emails fail."""
    sender = await make_user(db)
    role, _ = await make_role_with_permission(db, "cap.integrations.manage")
    await assign_role(db, user=sender, role=role, scope=RoleAssignmentScope.ALL)
    return sender


async def _told(db: AsyncSession, sender: User) -> list[str]:
    """What the person was told of failed emails, oldest first."""
    notes = await db.scalars(
        select(Notification)
        .where(
            Notification.event_key == gms.SEND_FAILED,
            Notification.recipient_user_id == sender.id,
        )
        .order_by(Notification.created_at)
    )
    return [note.body for note in notes]


async def test_a_first_small_number_is_not_the_last_word(
    db_async: AsyncSession,
) -> None:
    sender = await _sender(db_async)
    alert = await _add_published_alert(db_async)
    now = utc_now()
    queued = now - timedelta(minutes=40)
    db_async.add(_job(alert, 3, queued))
    db_async.add_all(
        _mail(_named(alert), outcome, queued)
        for outcome in ("failed", "pending", "retry")
    )
    await db_async.commit()
    first = (
        "1 of 3 emails of a warning could not be delivered so far. Still waiting: 2."
    )

    moment = now.replace(tzinfo=UTC)
    for _ in range(2):  # the second run says nothing new
        await gms_sweeps.email_failed(db_async, moment)
        await db_async.commit()
        assert await _told(db_async, sender) == [first]

    await db_async.execute(
        update(OutboundEmail)
        .where(OutboundEmail.dedupe_key.startswith(f"{_named(alert)}:"))
        .values(status="failed", next_retry_at=None)
    )
    await db_async.commit()
    for _ in range(2):
        await gms_sweeps.email_failed(db_async, moment + timedelta(minutes=5))
        await db_async.commit()
        assert await _told(db_async, sender) == [
            first,
            "None of the 3 emails of a warning could be delivered.",
        ]


async def test_duty_hears_early_that_warning_mail_keeps_failing(
    db_async: AsyncSession,
) -> None:
    """The tries of a warning mail go on for hours. Duty hears after about 15 minutes."""
    sender = await _sender(db_async)
    alert = await _add_published_alert(db_async)
    now = utc_now()
    mails = [_mail(_named(alert), "pending", now) for _ in range(3)]
    db_async.add_all([_job(alert, 3, now), *mails])
    await db_async.flush()
    messages = [
        Outbox(topic="email.deliver", payload={}, dedupe_key=str(mail.id))
        for mail in mails
    ]
    db_async.add_all(messages)
    await db_async.commit()
    moment = now.replace(tzinfo=UTC)
    await gms_sweeps.email_failed(db_async, moment)
    assert await _told(db_async, sender) == []

    # Many mails and one short run each time: none was tried often.
    messages[0].last_error, messages[0].attempts = "ResendError", 1
    await db_async.commit()
    await gms_sweeps.email_failed(db_async, moment + timedelta(minutes=14))
    assert await _told(db_async, sender) == []
    early = (
        "Emails of a warning keep failing. After more than 15 minutes 3 of 3 are still "
        "waiting. The system keeps trying for up to about 12 hours, as long as the "
        "warning is in force."
    )
    for _ in range(2):
        await gms_sweeps.email_failed(db_async, moment + timedelta(minutes=16))
        await db_async.commit()
        assert await _told(db_async, sender) == [early]

    for mail in mails:
        mail.status = "failed"
    await db_async.commit()
    await gms_sweeps.email_failed(db_async, moment + timedelta(hours=12))
    await db_async.commit()
    assert await _told(db_async, sender) == [
        early,
        "None of the 3 emails of a warning could be delivered.",
    ]


@pytest.mark.parametrize(
    ("error", "tries", "told"),
    [
        (None, 0, 0),
        ("RateLimitError", 0, 0),
        ("ResendError", 4, 0),
        ("ResendError", 5, 1),
    ],
)
async def test_a_long_list_that_is_getting_through_is_no_fault(
    db_async: AsyncSession, error: str | None, tries: int, told: int
) -> None:
    """Mails are still leaving. Only an address that keeps failing is worth a notice."""
    sender = await _sender(db_async)
    alert = await _add_published_alert(db_async)
    now = utc_now()
    queued = now - timedelta(minutes=20)
    left, waits = (_mail(_named(alert), s, queued) for s in ("sent", "pending"))
    left.sent_at = now - timedelta(minutes=1)
    db_async.add_all([_job(alert, 2, queued), left, waits])
    await db_async.flush()
    db_async.add(
        Outbox(
            topic="email.deliver",
            payload={},
            dedupe_key=str(waits.id),
            last_error=error,
            attempts=tries,
        )
    )
    await db_async.commit()
    await gms_sweeps.email_failed(db_async, now.replace(tzinfo=UTC))
    await db_async.commit()
    assert len(await _told(db_async, sender)) == told


@pytest.mark.parametrize(
    ("status", "scope"),
    [
        (CapStatus.EXERCISE, CapScope.PUBLIC),
        (CapStatus.ACTUAL, CapScope.RESTRICTED),
    ],
)
async def test_no_duty_notice_for_an_exercise_or_a_restricted_warning(
    db_async: AsyncSession, status: CapStatus, scope: CapScope
) -> None:
    sender = await _sender(db_async)
    alert = await _add_published_alert(db_async)
    alert.status = status
    alert.scope = scope
    now = utc_now()
    db_async.add_all([_job(alert, 1, now), _mail(_named(alert), "failed", now)])
    await db_async.commit()
    await gms_sweeps.email_failed(db_async, now.replace(tzinfo=UTC))
    await db_async.commit()
    assert await _told(db_async, sender) == []


@pytest.mark.parametrize(
    ("outcomes", "minutes", "expected"),
    [
        (
            ("failed", "failed"),
            1,
            "None of the 2 emails of a warning could be delivered.",
        ),
        (
            ("failed", "sent", "skipped"),
            1,
            "1 of 3 emails of a warning could not be delivered.",
        ),
        (("failed", "retry"), 29, None),
        (
            ("failed", "pending"),
            30,
            "1 of 2 emails of a warning could not be delivered so far. Still waiting: 1.",
        ),
        (("sent", "sent"), 31, None),
        (("failed", "failed"), 24 * 60 + 1, None),
    ],
)
async def test_duty_notice_once(
    db_async: AsyncSession,
    outcomes: tuple[str, ...],
    minutes: int,
    expected: str | None,
) -> None:
    sender = await _sender(db_async)
    alert = await _add_published_alert(db_async)
    now = utc_now()
    queued = now - timedelta(minutes=minutes)
    job = _job(alert, len(outcomes), queued)
    db_async.add(job)
    db_async.add_all(_mail(_named(alert), outcome, queued) for outcome in outcomes)
    await db_async.commit()

    moment = now.replace(tzinfo=UTC)
    await gms_sweeps.email_failed(db_async, moment)
    await db_async.commit()
    assert await gms_sweeps.email_failed(db_async, moment) == 0
    notes = await db_async.scalars(
        select(Notification).where(
            Notification.event_key == gms.SEND_FAILED,
            Notification.recipient_user_id == sender.id,
        )
    )
    if expected is None:
        assert notes.all() == []
        return
    notice = notes.one()
    assert notice.body == expected
    assert notice.repeat_count == 1
    assert notice.entity_id == str(job.id)
    assert notice.link_path == gms.alert_link(alert.identifier, alert.id, public=False)
