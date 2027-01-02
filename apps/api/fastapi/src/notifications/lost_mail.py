"""How many emails were lost: given up although nobody refused them. Read only.

An email is lost when its last try failed, or when its useful time ran out first. One the
provider refused for good (a wrong address) is not a fault of ours and is not counted
here; ``operational_metrics.email_refused`` watches those. One that was refused at the
very last attempt of a notification email is.

Three places hold them. A dead outbox message; an ``outbound_email`` given up as too
late, whose outbox message is ``done``; and a ``notification_delivery``, which has no
outbox message. Old rows that a drain only settles are not new losses: they count at the
time they were lost, not at the time they were settled.

Not counted, only logged as an error each: a mail the older drain gives up
(``dispatch.process_outbound_emails``, rows from before the outbox).
"""

from datetime import datetime

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from src.outbox import Outbox, OutboxStatus

from . import (
    aviationmet_handlers,
    dispatch,
    outbox_handlers,
    retry,
    service,
    transitions,
    usefulness,
)
from .models import Notification, NotificationDelivery, OutboundEmail

EMAIL_TOPICS = (outbox_handlers.EMAIL_SEND, service.EMAIL_DELIVER)
_WARNING_TEMPLATE = "cap-alert"


def _dead_since(since: datetime) -> sa.ColumnElement[bool]:
    return sa.and_(
        Outbox.topic.in_(EMAIL_TOPICS),
        Outbox.status == OutboxStatus.DEAD.value,
        Outbox.updated_at >= since,
    )


def _lost_delivery(since: datetime) -> sa.ColumnElement[bool]:
    late = NotificationDelivery.last_error == dispatch.TOO_LATE_ERROR
    return sa.and_(
        transitions.gave_up(NotificationDelivery),
        sa.or_(
            sa.and_(
                late, NotificationDelivery.created_at >= since - usefulness.DEFAULT
            ),
            sa.and_(
                sa.not_(late),
                NotificationDelivery.attempts >= retry.delivery_limit(),
                NotificationDelivery.updated_at >= since,
            ),
        ),
    )


async def count(session: AsyncSession, *, since: datetime) -> int:
    dead = sa.select(sa.func.count()).select_from(Outbox).where(_dead_since(since))
    # An ``email.send`` row is written when the mail is given up, so its own time is
    # right; an ``email.deliver`` row is older and its message has the time.
    too_late = (
        sa.select(sa.func.count())
        .select_from(OutboundEmail)
        .outerjoin(Outbox, dispatch.deliver_message())
        .where(
            transitions.gave_up(OutboundEmail),
            OutboundEmail.last_error == dispatch.TOO_LATE_ERROR,
            sa.func.coalesce(Outbox.updated_at, OutboundEmail.created_at) >= since,
        )
    )
    notifications = (
        sa.select(sa.func.count())
        .select_from(NotificationDelivery)
        .where(_lost_delivery(since))
    )
    total = await session.scalar(
        sa.select(
            dead.scalar_subquery()
            + too_late.scalar_subquery()
            + notifications.scalar_subquery()
        )
    )
    return int(total or 0)


async def count_warnings(session: AsyncSession, *, since: datetime) -> int:
    """Count dead CAP emails and lost aviation deliveries, excluding skips."""
    cap = (
        sa.select(sa.func.count())
        .select_from(Outbox)
        .outerjoin(OutboundEmail, dispatch.deliver_message())
        .where(
            _dead_since(since),
            sa.or_(
                OutboundEmail.template == _WARNING_TEMPLATE,
                Outbox.payload["template"].astext == _WARNING_TEMPLATE,
            ),
        )
    )
    aviation = (
        sa.select(sa.func.count())
        .select_from(NotificationDelivery)
        .where(
            _lost_delivery(since),
            NotificationDelivery.notification_id.in_(
                sa.select(Notification.id).where(
                    Notification.event_key == aviationmet_handlers.EVENT_KEY
                )
            ),
        )
    )
    total = await session.scalar(
        sa.select(cap.scalar_subquery() + aviation.scalar_subquery())
    )
    return int(total or 0)
