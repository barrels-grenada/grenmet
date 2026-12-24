"""Take a deleted person's name out of other people's notices (#1986).

A notice about a request names who made it: everybody who had to approve a leave request
has "Maria Joseph, Annual leave, 5 May to 9 May" in their list. The person's own notices
are deleted with the account. These belong to somebody else, so they stay and lose their
words.

A notice is found by the record it points to, and by nothing else. Its words are never
searched for a name: two people can have the same one, and it can have changed since.
What it says afterwards is the label of its event, and its link still opens the record.
"""

import uuid
from collections.abc import Iterable
from typing import Any, Final

from sqlalchemy import Select, func, select, tuple_, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry

from . import events, notices
from .models import Notification

ABOUT_DELETED: Final = "This was about somebody who has deleted their account."
_FORMER_SENDER: Final = "From a former staff member"


async def forget_person(
    session: AsyncSession,
    *,
    event_keys: Iterable[str],
    records: Select[Any],
) -> None:
    """Replace the words of every notice of these events about these records.

    ``records`` selects the entity type and the entity id, as the notice stores them. In
    the caller's transaction, no commit."""
    about = tuple_(Notification.entity_type, Notification.entity_id).in_(records)
    for key in event_keys:
        await session.execute(
            update(Notification)
            .where(Notification.event_key == key, about)
            .values(title=events.get(key).label, body=ABOUT_DELETED)
        )


async def forget_sender(session: AsyncSession, user_id: uuid.UUID) -> None:
    """A notice that the person wrote to colleagues stays with them, without the name.

    The audit entry of each send says who it was. The body is always "From <name>: <what
    they wrote>" (``notices.register``), so everything before the first colon goes."""
    sent = select(AuditEntry.entity_id).where(
        AuditEntry.entity_type == notices.AUDIT_ENTITY,
        AuditEntry.actor_user_id == user_id,
    )
    words = func.substr(Notification.body, func.strpos(Notification.body, ": "))
    await session.execute(
        update(Notification)
        .where(
            Notification.event_key == notices.NOTICE,
            Notification.entity_type == notices.AUDIT_ENTITY,
            Notification.entity_id.in_(sent),
        )
        .values(body=func.left(func.concat(_FORMER_SENDER, words), 1000))
    )
