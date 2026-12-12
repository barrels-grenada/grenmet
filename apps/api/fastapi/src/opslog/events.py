"""The integration event the ops log publishes (#2887, ADR-0078, ADR-0079).

``opslog.entry_posted`` carries a posted entry's identity and text. An entry
marked private is never published, so no consumer can show it. The occurrence
key is the entry id, so publishing twice adds nothing.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events
from src.models import BaseModel

from .models import OpsLogEntry
from .register import ENTRY_POSTED, PUBLISHER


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
