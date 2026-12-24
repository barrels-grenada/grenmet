"""Copy the photos of a fault into the order that repairs it.

The copy is a maintenance photo, so whoever may read the order may read it. The
original stays in its own module under its own key. The order never waits for a copy:
each photo is its own outbox message, and one that fails says "photo missing".
"""

import uuid
from collections.abc import Sequence
from datetime import timedelta

from sqlalchemy import Select, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.storage import uploads
from src.utils.datetime import utc_now

from .models import WorkOrder, WorkOrderLine

COPY_TOPIC = "workorders.copy_photo"
DISCARD_TOPIC = "workorders.discard_photo_copy"
PURPOSE = "workorder-photo"
#: A storage call that was given up may still finish in its thread, so wait for it.
DISCARD_AFTER = timedelta(minutes=10)
#: Storage that refused every try is asked again after a day, then after 2, 4, 8, ...
DISCARD_AGAIN_AFTER_DAYS = 1


async def request_copies(
    session: AsyncSession, order: WorkOrder, file_ids: Sequence[uuid.UUID]
) -> bool:
    """Ask for a copy of each photo the order was not given before, one that is hidden
    now included. Whether there was any."""
    given = set(
        await session.scalars(
            select(WorkOrderLine.source_file_id).where(
                WorkOrderLine.organisation_id == order.organisation_id,
                WorkOrderLine.order_id == order.id,
                WorkOrderLine.source_file_id.is_not(None),
            )
        )
    )
    wanted = [file_id for file_id in dict.fromkeys(file_ids) if file_id not in given]
    for file_id in wanted:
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
    return bool(wanted)


def _waiting(message: outbox.OutboxMessage) -> Select[tuple[WorkOrderLine]]:
    return (
        select(WorkOrderLine)
        .where(
            WorkOrderLine.id == message.payload["line_id"],
            WorkOrderLine.organisation_id == message.organisation_id,
            WorkOrderLine.file_id.is_(None),
            WorkOrderLine.hidden_file_id.is_(None),
        )
        .execution_options(populate_existing=True)
    )


async def _mark_missing(
    session: AsyncSession, message: outbox.OutboxMessage, _error: Exception
) -> None:
    line = await session.scalar(_waiting(message).with_for_update())
    if line is not None and line.hidden_at is None:
        line.photo_missing = True
        await session.flush()
    await _discard_later(session, message, str(message.id), DISCARD_AFTER)


async def _discard_later(
    session: AsyncSession,
    message: outbox.OutboxMessage,
    copy_id: str,
    after: timedelta,
    *,
    next_days: int = DISCARD_AGAIN_AFTER_DAYS,
) -> None:
    now = utc_now()
    await outbox.enqueue(
        session,
        topic=DISCARD_TOPIC,
        organisation_id=message.organisation_id,
        # An operator may start the copy again, and it may be given up again.
        dedupe_key=f"{copy_id}:{now.isoformat()}",
        payload={"copy_id": copy_id, "next_days": next_days},
        run_at=now + after,
    )


async def _discard_tomorrow(
    session: AsyncSession, message: outbox.OutboxMessage, _error: Exception
) -> None:
    days = message.payload["next_days"]
    await _discard_later(
        session,
        message,
        message.payload["copy_id"],
        timedelta(days=days),
        next_days=min(days * 2, 365),
    )


@outbox.handler(DISCARD_TOPIC, on_dead=_discard_tomorrow)
async def discard_copy(session: AsyncSession, message: outbox.OutboxMessage) -> None:
    """Remove what a copy that ended without a file may have left in storage. The lock
    on the copy's own message keeps an operator from starting it again meanwhile."""
    copy_id = uuid.UUID(message.payload["copy_id"])
    if message.organisation_id is None:
        return
    of_the_copy = (
        outbox.Outbox.id == copy_id,
        outbox.Outbox.topic == COPY_TOPIC,
    )
    ended = await session.scalar(
        select(outbox.Outbox.id)
        .where(*of_the_copy, outbox.Outbox.status != outbox.OutboxStatus.PENDING.value)
        .with_for_update(skip_locked=True)
    )
    # Waiting or running again: its own end asks for this again. A message that
    # retention has deleted can't start again.
    if ended is None and await session.scalar(
        select(outbox.Outbox.id).where(*of_the_copy)
    ):
        return
    await uploads.discard_copy(
        session, copy_id, organisation_id=message.organisation_id, purpose=PURPOSE
    )


@outbox.handler(COPY_TOPIC, on_dead=_mark_missing)
async def copy_photo(session: AsyncSession, message: outbox.OutboxMessage) -> None:
    """The line is locked only to write the result: storage may take minutes, and
    people work on the order meanwhile."""
    line = await session.scalar(_waiting(message))
    if line is None or line.hidden_at is not None or line.source_file_id is None:
        # An earlier try may have written the object and then been lost.
        await _discard_later(session, message, str(message.id), DISCARD_AFTER)
        return
    copied = await uploads.copy_to_purpose(
        session,
        line.source_file_id,
        copy_id=message.id,
        organisation_id=line.organisation_id,
        from_app=message.payload["app"],
        purpose=PURPOSE,
    )
    if copied is None:
        await _discard_later(session, message, str(message.id), DISCARD_AFTER)
    line = await session.scalar(_waiting(message).with_for_update())
    if line is None:
        return
    if line.hidden_at is not None:
        # Hidden during the copy: kept like the photo of any hidden line.
        line.hidden_file_id = copied
    else:
        line.file_id = copied
        line.photo_missing = copied is None
    await session.flush()
