"""The outbox tries mail for about twelve hours to outlive a provider outage.
``usefulness`` ends it sooner.

The first pauses are 1, 2, 4 and 8 minutes. After that, urgent mail (including
warnings and account mail) has 15-minute pauses. Ordinary pauses double up to
four hours.

The whole time must stay under a day. A try that timed out may have been accepted, and
only the idempotency key then stops a second copy; Resend keeps a key for 24 hours.
The pauses alone cannot promise that: a stopped worker, or a queue too long for a run,
puts a try off. The first outbox try saves a cutoff in the message before sending
(``KEY_WINDOW``), and ``usefulness`` refuses a try after it.

A CAP outbox warning has no last moment. One still in force after a day of failures goes out,
because a second copy does less harm than none.

Notification deliveries stop at one day from creation. Urgent events get 52 tries,
ordinary events the configured 11 by default. Both schedules span about 12 hours.
An explicit drain limit overrides either schedule.

A server from before this module gives up at five attempts. After a rollback it takes no
``notification_delivery`` with more, as with any mail that used up its attempts there.
"""

from dataclasses import replace
from datetime import timedelta

import sqlalchemy as sa

from src import outbox
from src.utils.datetime import utc_now

from . import events, usefulness
from .config import notification_settings
from .models import Notification, NotificationDelivery

ORDINARY = outbox.RetryPolicy(max_attempts=11, max_pause_seconds=4 * 3600)
URGENT = outbox.RetryPolicy(max_attempts=52, max_pause_seconds=15 * 60)
KEY_WINDOW = timedelta(hours=23)


def delivery_policy(*, urgent: bool, max_attempts: int | None) -> outbox.RetryPolicy:
    if urgent and max_attempts is None:
        return URGENT
    return replace(
        URGENT if urgent else ORDINARY,
        max_attempts=max_attempts or notification_settings.NOTIFICATIONS_MAX_ATTEMPTS,
    )


def urgent_delivery() -> sa.ColumnElement[bool]:
    return sa.exists().where(
        Notification.id == NotificationDelivery.notification_id,
        Notification.event_key.in_([e.key for e in events.all_events() if e.urgent]),
    )


def delivery_limit(max_attempts: int | None = None) -> int | sa.ColumnElement[int]:
    """SQL counterpart for claims, old unfinished retries and the loss monitor."""
    ordinary = delivery_policy(urgent=False, max_attempts=max_attempts)
    priority = delivery_policy(urgent=True, max_attempts=max_attempts)
    if ordinary.max_attempts == priority.max_attempts:
        return ordinary.max_attempts
    return sa.case(
        (urgent_delivery(), priority.max_attempts),
        else_=ordinary.max_attempts,
    )


def rule(message: outbox.OutboxMessage, rank: int) -> outbox.RetryPolicy:
    policy = ORDINARY if rank == outbox.ORDINARY else URGENT
    until = usefulness.from_payload(message.payload)
    if rank == outbox.WARNING or message.attempts > 0:
        return replace(policy, until=until)
    last = utc_now() + KEY_WINDOW
    if until is not None and until <= last:
        return replace(policy, until=until)
    return replace(policy, until=last, remember=usefulness.entry(last))
