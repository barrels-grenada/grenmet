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

from . import dispatch, outbox_handlers, service, transitions, usefulness
from .config import notification_settings
from .models import NotificationDelivery, OutboundEmail

EMAIL_TOPICS = (outbox_handlers.EMAIL_SEND, service.EMAIL_DELIVER)
_WARNING_TEMPLATE = "cap-alert"


def _dead_since(since: datetime) -> sa.ColumnElement[bool]:
    return sa.and_(
        Outbox.topic.in_(EMAIL_TOPICS),
        Outbox.status == OutboxStatus.DEAD.value,
        Outbox.updated_at >= since,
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
    late = NotificationDelivery.last_error == dispatch.TOO_LATE_ERROR
    notifications = (
        sa.select(sa.func.count())
        .select_from(NotificationDelivery)
        .where(
            NotificationDelivery.channel == "email",
            transitions.gave_up(NotificationDelivery),
            sa.or_(
                sa.and_(
                    late, NotificationDelivery.created_at >= since - usefulness.DEFAULT
                ),
                sa.and_(
                    sa.not_(late),
                    NotificationDelivery.attempts
                    >= notification_settings.NOTIFICATIONS_MAX_ATTEMPTS,
                    NotificationDelivery.updated_at >= since,
                ),
            ),
        )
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
    """Lost mails that carried a weather warning. A warning has no useful time of its
    own, so only a dead message loses one; one that ended first is skipped, not lost."""
    total = await session.scalar(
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
    return int(total or 0)
