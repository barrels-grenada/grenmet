"""The integration event the ops log publishes (#2887, ADR-0078, ADR-0079).

``opslog.entry_posted`` carries a posted entry's identity and text. An entry
marked private is never published, so no consumer can show it. The occurrence
key is the entry id, so publishing twice adds nothing.

``opslog.entry_updated`` (#4220) carries the entry after an edit. Its key is the
entry id and the edit time, so each edit is one event. An entry that is private
publishes it with ``private`` true, which tells a consumer to drop the entry.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events, outbox
from src.models import BaseModel

from .messages import CATEGORY_ENTRY_TOPIC
from .models import OpsLogEntry
from .register import ENTRY_POSTED, ENTRY_UPDATED, PUBLISHER


class OpsLogEntryEvent(BaseModel):
    """What a consumer learns about a posted entry."""

    entry_id: str
    log_id: str
    text: str
    private: bool = False


async def publish_entry_posted(session: AsyncSession, entry: OpsLogEntry) -> None:
    """Publish the entry in the caller's transaction (no commit). A private entry
    publishes nothing."""
    if entry.private:
        return
    await integration_events.publish(
        session,
        publisher=PUBLISHER,
        event=ENTRY_POSTED,
        data=OpsLogEntryEvent(
            entry_id=entry.id,
            log_id=entry.log_id,
            text=entry.text,
            private=False,
        ),
        key=entry.id,
        organisation_id=entry.organisation_id,
    )
    if entry.category_id is not None:
        await outbox.enqueue(
            session,
            topic=CATEGORY_ENTRY_TOPIC,
            organisation_id=entry.organisation_id,
            dedupe_key=entry.id,
            payload={"entry_id": entry.id, "category_id": entry.category_id},
        )


async def publish_entry_updated(session: AsyncSession, entry: OpsLogEntry) -> None:
    """Publish the edited entry in the caller's transaction (no commit)."""
    stamp = entry.edited_at.isoformat() if entry.edited_at else ""
    await integration_events.publish(
        session,
        publisher=PUBLISHER,
        event=ENTRY_UPDATED,
        data=OpsLogEntryEvent(
            entry_id=entry.id,
            log_id=entry.log_id,
            text="" if entry.private else entry.text,
            private=bool(entry.private),
        ),
        key=f"{entry.id}:{stamp}",
        organisation_id=entry.organisation_id,
    )
