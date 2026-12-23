"""``workorders.changed``: keep what the finding shows of its work order.

Imported by the worker through the manifest's ``worker_modules``. A message that
names a finding the organisation does not have is dead-lettered.
"""

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox

from .messages import FINDING_KIND, WORK_ORDER_CHANGED_TOPIC, WorkOrderChanged
from .models import Finding


@outbox.handler(WORK_ORDER_CHANGED_TOPIC)
async def work_order_changed(
    session: AsyncSession, message: outbox.OutboxMessage
) -> None:
    try:
        payload = WorkOrderChanged.model_validate(message.payload)
    except ValidationError as exc:
        raise outbox.TerminalFailure("workorders.changed payload is not valid") from exc
    if payload.source_kind != FINDING_KIND:
        return
    organisation_id = message.organisation_id
    if organisation_id is None or payload.organisation_id not in (
        None,
        organisation_id,
    ):
        raise outbox.TerminalFailure("workorders.changed needs one organisation")
    finding = await session.scalar(
        select(Finding)
        .where(
            Finding.id == payload.source_id,
            Finding.organisation_id == organisation_id,
        )
        .with_for_update()
    )
    if finding is None:
        raise outbox.TerminalFailure("workorders.changed names no finding here")
    finding.work_order_id = payload.work_order_id
    finding.work_order_number = (
        None if payload.number is None else str(payload.number)[:40]
    )
    finding.work_order_status = payload.status
