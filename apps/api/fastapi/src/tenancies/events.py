"""Integration events of tenancies (ADR-0079): a numbered key went out or came back.

An item row is one hand-over, so its id names the occurrence: a repeat adds nothing,
and handing the same key out again is a new row and a new event. No names and no word
on what the key opens. Without a reader nothing is stored.
"""

import uuid
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events
from src.models import BaseModel

from .models import IssuedItem, TenancyItemKind
from .register import PUBLISHER


class KeyEvent(BaseModel):
    item_id: uuid.UUID
    key_number: str
    tenancy_id: uuid.UUID


async def publish_key(
    session: AsyncSession, item: IssuedItem, event: str, at: datetime
) -> None:
    """Publish in the caller's transaction (no commit). Equipment is not reported."""
    if item.kind != TenancyItemKind.KEY.value or item.number is None:
        return
    await integration_events.publish(
        session,
        publisher=PUBLISHER,
        event=event,
        data=KeyEvent(
            item_id=item.id, key_number=item.number, tenancy_id=item.tenancy_id
        ),
        key=str(item.id),
        organisation_id=item.organisation_id,
        occurred_at=at,
    )
