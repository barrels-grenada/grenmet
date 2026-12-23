"""Drops a queued warning mail that must no longer go out (#4798): its reader
unsubscribed, or its warning ended while it waited.

Installed by the cap manifest's ``registrations``, so the platform mail code
imports no CAP code. The mail is found by the dedupe key ``email_channel`` gives
it, ``cap-mail:<alert id>:<subscription id>``. A key in any other form, or a check
that fails, sends: a warning is never dropped on a guess.
"""

import logging
import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.models import CapAlert, CapLifecycleState, CapMessageType, CapReference
from src.subscriptions import list_hooks
from src.subscriptions.models import ListSubscription, SubscriptionStatus

logger = logging.getLogger(__name__)

_PREFIX = "cap-mail:"


def _identity(dedupe_key: str) -> tuple[uuid.UUID, uuid.UUID] | None:
    """``(alert id, subscription id)`` of a warning mail's key, else None."""
    if not dedupe_key.startswith(_PREFIX):
        return None
    alert_id, _, subscription_id = dedupe_key.removeprefix(_PREFIX).partition(":")
    try:
        return uuid.UUID(alert_id), uuid.UUID(subscription_id)
    except ValueError:
        return None


async def _reason(
    session: AsyncSession, alert_id: uuid.UUID, subscription_id: uuid.UUID
) -> str | None:
    status = await session.scalar(
        select(ListSubscription.status).where(ListSubscription.id == subscription_id)
    )
    if status != SubscriptionStatus.CONFIRMED.value:
        return "No longer subscribed to this list"
    from src.cap.publish import dispatch

    alert = await session.get(CapAlert, alert_id, populate_existing=True)
    if alert is None:
        return None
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
