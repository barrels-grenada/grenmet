"""Count lost emails and dead aviation warning events. Read only.

A dead warning event counts once, before any deliveries exist. Lost skips count
at skip time. A sent follow-up can cover a cancelled or replaced warning.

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
from sqlalchemy.orm import aliased

from src import integration_events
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


def _warning_events() -> sa.ColumnElement[bool]:
    return Outbox.topic.in_(
        [
            route.topic
            for route in integration_events.catalogue().routes
            if route.consumer == "notifications"
            and route.warning_priority
            and route.event.startswith("aviationmet.")
        ]
    )


def _dead_since(since: datetime) -> sa.ColumnElement[bool]:
    return sa.and_(
        sa.or_(Outbox.topic.in_(EMAIL_TOPICS), _warning_events()),
        Outbox.status == OutboxStatus.DEAD.value,
        Outbox.updated_at >= since,
    )


def _lost_skip(notice: type[Notification]) -> sa.ColumnElement[bool]:
    reason = NotificationDelivery.last_error
    warning = aviationmet_handlers
    # Build one set of covered recipients per query, not a history scan per skip.
    recipient = (Notification.organisation_id, Notification.recipient_user_id)
    key = sa.tuple_(notice.organisation_id, notice.recipient_user_id, notice.entity_id)
    sent = (
        sa.select(*recipient, Notification.entity_id)
        .join(NotificationDelivery)
        .where(
            Notification.event_key == warning.EVENT_KEY,
            NotificationDelivery.channel == "email",
            NotificationDelivery.sent_at.is_not(None),
        )
        .correlate(None)
    )
    cancelled = sent.where(Notification.entity_type == warning.CANCELLATION)
    replaced: sa.ColumnElement[bool] = sa.false()
    if warning.replacements is not None:
        chain = warning.replacements().subquery()
        amendments = (
            sent.where(Notification.entity_type == warning.WARNING)
            .join(chain, chain.c.id == Notification.entity_id)
            .with_only_columns(*recipient, chain.c.supersedes_id)
        )
        replaced = key.in_(amendments)
    # The drain counts the skip itself. Only a failed attempt can precede it.
    failed_first = NotificationDelivery.attempts > 1
    return sa.case(
        (notice.event_key != warning.EVENT_KEY, failed_first),
        (reason.in_([warning.INELIGIBLE, dispatch.INACTIVE]), False),
        (reason == warning.CANCELLED, ~key.in_(cancelled)),
        (reason == warning.REPLACED, ~replaced),
        else_=sa.or_(
            failed_first, reason.in_([warning.EXPIRED, "Manual warning handoff"])
        ),
    )


def _lost_deliveries(
    since: datetime, *, warnings_only: bool = False
) -> sa.Select[tuple[int]]:
    notice = aliased(Notification)
    late = NotificationDelivery.last_error == dispatch.TOO_LATE_ERROR
    gave_up = sa.and_(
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
    lost = sa.or_(
        gave_up,
        sa.and_(
            transitions.skipped(NotificationDelivery),
            _lost_skip(notice),
            NotificationDelivery.updated_at >= since,
        ),
    )
    query = (
        sa.select(sa.func.count())
        .select_from(NotificationDelivery)
        .join(notice)
        .where(lost)
    )
    if warnings_only:
        query = query.where(notice.event_key == aviationmet_handlers.EVENT_KEY)
    return query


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
    notifications = _lost_deliveries(since)
    total = await session.scalar(
        sa.select(
            dead.scalar_subquery()
            + too_late.scalar_subquery()
            + notifications.scalar_subquery()
        )
    )
    return int(total or 0)


async def count_warnings(session: AsyncSession, *, since: datetime) -> int:
    """Count dead CAP emails, dead aviation events and lost aviation deliveries."""
    dead = (
        sa.select(sa.func.count())
        .select_from(Outbox)
        .outerjoin(OutboundEmail, dispatch.deliver_message())
        .where(
            _dead_since(since),
            sa.or_(
                _warning_events(),
                OutboundEmail.template == _WARNING_TEMPLATE,
                Outbox.payload["template"].astext == _WARNING_TEMPLATE,
            ),
        )
    )
    aviation = _lost_deliveries(since, warnings_only=True)
    total = await session.scalar(
        sa.select(dead.scalar_subquery() + aviation.scalar_subquery())
    )
    return int(total or 0)
