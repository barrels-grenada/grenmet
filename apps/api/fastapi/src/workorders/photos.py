"""Copy the photos of a fault into the order that repairs it.

The copy is a maintenance photo, so whoever may read the order may read it. The
original stays in its own module under its own key. The order never waits for a copy:
each photo is its own outbox message, and one that fails says "photo missing".
"""

import uuid
from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.storage import uploads

from .models import WorkOrder, WorkOrderLine

COPY_TOPIC = "workorders.copy_photo"
PURPOSE = "workorder-photo"


async def request_copies(
    session: AsyncSession, order: WorkOrder, file_ids: Sequence[uuid.UUID]
) -> None:
    for file_id in dict.fromkeys(file_ids):
        line = WorkOrderLine(
            organisation_id=order.organisation_id,
            order_id=order.id,
            source_file_id=file_id,
        )
        session.add(line)
        await session.flush()
        await outbox.enqueue(
            session,
            topic=COPY_TOPIC,
            organisation_id=order.organisation_id,
            dedupe_key=line.id,
            # Only a file of the module that asked: "inspections.finding" is inspections.
            payload={
                "line_id": line.id,
                "app": (order.source_kind or "").split(".", 1)[0],
            },
        )


async def _waiting_line(
    session: AsyncSession, message: outbox.OutboxMessage
) -> WorkOrderLine | None:
    line: WorkOrderLine | None = await session.scalar(
        select(WorkOrderLine)
        .where(
            WorkOrderLine.id == message.payload["line_id"],
            WorkOrderLine.organisation_id == message.organisation_id,
            WorkOrderLine.file_id.is_(None),
            WorkOrderLine.hidden_at.is_(None),
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return line


async def _mark_missing(
    session: AsyncSession, message: outbox.OutboxMessage, _error: Exception
) -> None:
    line = await _waiting_line(session, message)
    if line is not None:
        line.photo_missing = True
        await session.flush()


@outbox.handler(COPY_TOPIC, on_dead=_mark_missing)
async def copy_photo(session: AsyncSession, message: outbox.OutboxMessage) -> None:
    line = await _waiting_line(session, message)
    if line is None or line.source_file_id is None:
        return
    line.file_id = await uploads.copy_to_purpose(
        session,
        line.source_file_id,
        organisation_id=line.organisation_id,
        from_app=message.payload["app"],
        purpose=PURPOSE,
    )
    line.photo_missing = line.file_id is None
    await session.flush()
