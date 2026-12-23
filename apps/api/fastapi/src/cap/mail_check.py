"""Drops a queued warning mail that must no longer go out (#4798): its reader
unsubscribed, or its warning ended while it waited.

Installed by the cap manifest's ``registrations``, so the platform mail code
imports no CAP code. The mail is found by the dedupe key ``email_channel`` gives
it. A key that names no one exactly is sent: a warning is never dropped on a guess.
"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.models import CapAlert
from src.notifications.service import DEDUPE_KEY_MAX
from src.subscriptions import list_hooks
from src.subscriptions.models import ListSubscription, SubscriptionStatus

_PREFIX = "cap-alert:"


def _identity(dedupe_key: str) -> tuple[str, uuid.UUID] | None:
    """``(alert identifier, subscription id)`` of a whole key, else None. A key as
    long as the column may have been cut, and a cut one can name another alert."""
    if not dedupe_key.startswith(_PREFIX) or len(dedupe_key) >= DEDUPE_KEY_MAX:
        return None
    identifier, _, tail = dedupe_key.removeprefix(_PREFIX).rpartition(":")
    try:
        subscription_id = uuid.UUID(tail)
    except ValueError:
        return None
    if not identifier or str(subscription_id) != tail:
        return None
    return identifier, subscription_id


async def _withdrawn(session: AsyncSession, dedupe_key: str) -> str | None:
    identity = _identity(dedupe_key)
    if identity is None:
        return None
    identifier, subscription_id = identity
    status = await session.scalar(
        select(ListSubscription.status).where(ListSubscription.id == subscription_id)
    )
    if status != SubscriptionStatus.CONFIRMED.value:
        return "No longer subscribed to this list"
    from src.cap.publish import dispatch

    alert = await session.scalar(
        select(CapAlert)
        .where(CapAlert.identifier == identifier)
        .execution_options(populate_existing=True)
    )
    if alert is None:
        return None
    return await dispatch.alert_not_in_force(session=session, alert=alert)


def register() -> None:
    list_hooks.register_mail_withdrawn(_withdrawn)
