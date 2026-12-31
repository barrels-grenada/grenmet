"""Looks at a queued warning mail right before it is sent. Drops one that must no
longer go out (#4798): its reader unsubscribed, or its warning ended while it
waited (``publish/in_force.py``). Writes the others again from the warning, so
advice that is over by now is not given as if it still counted (#4783).

Installed by the cap manifest's ``registrations``, so the platform mail code
imports no CAP code. The mail is found by the dedupe key ``email_channel`` gives
it, ``cap-mail:<alert id>:<subscription id>``. A key in any other form, or a check
that fails, sends the mail as it was queued: a warning is never dropped on a guess.
"""

import logging
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.models import CapAlert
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
    from src.cap.publish import in_force

    reason = await in_force.reason_not_to_send(session=session, alert_id=alert_id)
    if reason is not None:
        # When that fails, the mail counts as not checked and goes out.
        await in_force.queue_the_later_ones(
            session=session, alert_id=alert_id, kind="publish.email"
        )
    return reason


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


async def _written_again(
    session: AsyncSession, dedupe_key: str
) -> tuple[str, dict[str, Any]] | None:
    """Subject and props of a warning mail as they are now; None keeps the queued ones."""
    identity = _identity(dedupe_key)
    if identity is None:
        return None
    from src.cap.publish import content, email_channel

    try:
        async with session.begin_nested():
            alert = await session.get(CapAlert, identity[0], populate_existing=True)
            if alert is None:
                return None
            now = await content.load_content(session=session, alert=alert)
        return None if now is None else email_channel.written(now)
    except Exception as exc:
        logger.error(
            "Warning mail could not be written again; sending it as queued",
            extra={"error_type": type(exc).__name__},
        )
        return None


def register() -> None:
    list_hooks.register_mail_withdrawn(_withdrawn)
    list_hooks.register_mail_refresh(_written_again)
