"""A photo of a report that was not saved, which could not be deleted at once.

The form stores the picture before it writes the report. When the report is not saved
and the storage does not answer the delete, the object would stay for ever, so one outbox
message is written in a short transaction of its own; its handler deletes the object and
lets the outbox retry until it works. The payload is the object key (an organisation id
and a random id): no word of the report, no name, no contact.
"""

import logging

from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.storage import service as storage

logger = logging.getLogger(__name__)

TOPIC = "cases.photo_discard"


class DiscardPayload(BaseModel):
    key: str


async def enqueue(session: AsyncSession, *, organisation_id: str, key: str) -> None:
    """Write the message and commit it at once. The session holds nothing else: the
    caller has rolled back the report's transaction."""
    try:
        await outbox.enqueue(
            session,
            topic=TOPIC,
            organisation_id=organisation_id,
            dedupe_key=f"cases.photo-discard:{key}",
            payload={"key": key},
        )
        # commit: a short transaction of its own, after the report's was rolled back
        await session.commit()
    except Exception:
        await session.rollback()
        logger.exception(
            "Could not queue the removal of a photo", extra={"area": "cases"}
        )


@outbox.handler(TOPIC)
async def discard(_session: AsyncSession, message: outbox.OutboxMessage) -> None:
    try:
        payload = DiscardPayload.model_validate(message.payload)
    except ValidationError as exc:
        raise outbox.TerminalFailure(
            "cases.photo_discard payload is not valid"
        ) from exc
    # A failure is raised: the outbox tries again later. Deleting twice does no harm.
    await run_in_threadpool(storage.storage_service.delete_object, payload.key)
