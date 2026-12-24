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

from sqlalchemy import (
    JSON,
    Select,
    case,
    column,
    func,
    select,
    true,
    tuple_,
    update,
)
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry

from . import events, notices
from .models import Notification

ABOUT_DELETED: Final = "This was about somebody who has deleted their account."
FORMER_SENDER: Final = "From a former staff member: "
SENT_BY_DELETED: Final = "This was sent by somebody who has deleted their account."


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

    The audit entry of each send says who it was, and holds the title and the message. The
    notice is made again from these two, because an organisation can put the name anywhere
    in its own wording. An entry without them leaves the event's label and no words."""
    change = func.json_array_elements(AuditEntry.changes).table_valued(
        column("value", JSON)
    )

    def written(field: str) -> Any:
        value = change.c.value
        return func.max(value["new"].as_string()).filter(
            value["field"].as_string() == field
        )

    sent = (
        select(
            AuditEntry.entity_id,
            written("title").label("title"),
            written("message").label("message"),
        )
        .select_from(AuditEntry)
        .outerjoin(change, true())
        .where(
            AuditEntry.entity_type == notices.AUDIT_ENTITY,
            AuditEntry.actor_user_id == user_id,
        )
        .group_by(AuditEntry.entity_id)
        .subquery()
    )
    label = events.get(notices.NOTICE).label
    await session.execute(
        update(Notification)
        .where(
            Notification.event_key == notices.NOTICE,
            Notification.entity_type == notices.AUDIT_ENTITY,
            Notification.entity_id == sent.c.entity_id,
        )
        .values(
            title=func.left(func.coalesce(sent.c.title, label), 200),
            body=case(
                (sent.c.message.is_(None), SENT_BY_DELETED),
                else_=func.left(func.concat(FORMER_SENDER, sent.c.message), 1000),
            ),
        )
        .execution_options(synchronize_session=False)
    )
