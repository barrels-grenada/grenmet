"""Drops a queued warning mail that must no longer go out (#4798): its reader
unsubscribed, or its warning ended while it waited.

Installed by the cap manifest's ``registrations``, so the platform mail code
imports no CAP code. The mail is found by the dedupe key ``email_channel`` gives
it: ``cap-alert:<alert id>:<subscription id>``, or the alert's identifier in the
first place for mail queued before that. A key that names no one exactly, or a
check that fails, sends: a warning is never dropped on a guess.
"""

import logging
import uuid

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.models import CapAlert, CapLifecycleState, CapMessageType, CapReference
from src.notifications.service import DEDUPE_KEY_MAX
from src.subscriptions import list_hooks
from src.subscriptions.models import ListSubscription, SubscriptionStatus

logger = logging.getLogger(__name__)

_PREFIX = "cap-alert:"


def _uuid(value: str) -> uuid.UUID | None:
    """``value`` as a UUID written the canonical way, else None."""
    try:
        parsed = uuid.UUID(value)
    except ValueError:
        return None
    return parsed if str(parsed) == value else None


def _identity(dedupe_key: str) -> tuple[str, uuid.UUID] | None:
    """``(alert id or identifier, subscription id)`` of a whole key, else None. A
    key as long as the column may have been cut, and a cut one can name another
    alert."""
    if not dedupe_key.startswith(_PREFIX) or len(dedupe_key) >= DEDUPE_KEY_MAX:
        return None
    alert_ref, _, tail = dedupe_key.removeprefix(_PREFIX).rpartition(":")
    subscription_id = _uuid(tail)
    if not alert_ref or subscription_id is None:
        return None
    return alert_ref, subscription_id


async def _reason(
    session: AsyncSession, alert_ref: str, subscription_id: uuid.UUID
) -> str | None:
    status = await session.scalar(
        select(ListSubscription.status).where(ListSubscription.id == subscription_id)
    )
    if status != SubscriptionStatus.CONFIRMED.value:
        return "No longer subscribed to this list"
    from src.cap.publish import dispatch

    named = [CapAlert.identifier == alert_ref]
    if (alert_id := _uuid(alert_ref)) is not None:
        named.append(CapAlert.id == alert_id)
    alerts = (
        await session.scalars(
            select(CapAlert)
            .where(or_(*named))
            .limit(2)
            .execution_options(populate_existing=True)
        )
    ).all()
    if len(alerts) != 1:
        return None
    alert = alerts[0]
    if alert.msg_type != CapMessageType.UPDATE:
        return await dispatch.alert_not_in_force(session=session, alert=alert)
    # A held Update still goes out after running out of time, but not once it is
    # cancelled or replaced.
    if alert.lifecycle_state == CapLifecycleState.CANCELLED:
        return "alert is cancelled"
    later = await session.scalar(
        select(CapAlert.id)
        .join(CapReference, CapReference.alert_id == CapAlert.id)
        .where(
            CapReference.identifier == alert.identifier,
            CapAlert.published_at.is_not(None),
            CapAlert.msg_type.in_((CapMessageType.UPDATE, CapMessageType.CANCEL)),
            CapAlert.sender == alert.sender,
            CapAlert.status == alert.status,
            CapAlert.scope == alert.scope,
        )
        .limit(1)
    )
    return "alert is replaced" if later else None


async def _withdrawn(session: AsyncSession, dedupe_key: str) -> str | None:
    identity = _identity(dedupe_key)
    if identity is None:
        return None
    try:
        # A savepoint, so a failed query leaves the send's transaction usable.
        async with session.begin_nested():
            return await _reason(session, *identity)
    except Exception as exc:
        logger.error(
            "Warning mail check failed; sending",
            extra={"error_type": type(exc).__name__},
        )
        return None


def register() -> None:
    list_hooks.register_mail_withdrawn(_withdrawn)
