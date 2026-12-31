"""What the outbox says about a queued mail."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.notifications import service
from src.notifications.models import OutboundEmail
from src.outbox import Outbox


async def queued_kind(db: AsyncSession, mail: OutboundEmail) -> str | None:
    """The kind that ``service.enqueue_email`` queued ``mail`` with (#3041)."""
    payload = await db.scalar(
        select(Outbox.payload).where(
            Outbox.topic == service.EMAIL_DELIVER, Outbox.dedupe_key == str(mail.id)
        )
    )
    assert payload is not None
    return payload.get("kind")
