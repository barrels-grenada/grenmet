"""Outbox handler: end a replayed session chain that lock conflicts kept from finishing.

``end_reused_session_chain_with_retry`` queues ``auth.session_chain_end`` when its
inline attempts conflict (#2193). The worker then ends the chain of the replayed
session. The handler is idempotent: an ended chain is left alone and writes nothing,
so at-least-once delivery is safe. The payload holds only a session id.
"""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.auth import closures, sessions
from src.auth.closure_models import AccountClosure
from src.auth.models import Session as LoginSession
from src.auth.models import User
from src.notifications.outbox_handlers import send_check


@outbox.handler(sessions.REPLAY_CHAIN_END_TOPIC)
async def end_session_chain(
    session: AsyncSession, message: outbox.OutboxMessage
) -> None:
    replayed = await session.get(
        LoginSession, uuid.UUID(message.payload["replayed_session_id"])
    )
    if replayed is None:
        return
    await sessions.finish_reused_session_chain(session=session, db_session=replayed)


@send_check(closures.REMINDER_PREFIX)
async def _closure_reminder_not_to_send(
    session: AsyncSession, message: outbox.OutboxMessage
) -> str | None:
    """A reminder that waited while its account was restored, wiped or switched on."""
    closure = await session.get(
        AccountClosure,
        uuid.UUID(message.dedupe_key.removeprefix(closures.REMINDER_PREFIX)),
    )
    if closure is not None and closure.ended_at is None:
        user = await session.get(User, closure.user_id)
        if user is not None and not user.is_active:
            return None
    return "The account is not closed any more"
