"""``workorders.changed``: keep what the finding shows of its work order.

A version that is not higher than the stored one is ignored: messages can arrive
late or twice. A refusal puts the finding back to open, so it can be asked again.

Imported by the worker through the manifest's ``worker_modules``. A message that
names a finding the organisation does not have is dead-lettered.
"""

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox

from .messages import (
    FINDING_KIND,
    REFUSED_STATUS,
    WORK_ORDER_CHANGED_TOPIC,
    WorkOrderChanged,
)
from .models import Finding, FindingStatus
from .transitions import move_finding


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
    if organisation_id is None or payload.organisation_id != organisation_id:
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
    if payload.status == REFUSED_STATUS:
        _refused(finding, payload.reason)
    else:
        _changed(finding, payload)


def _refused(finding: Finding, reason: str | None) -> None:
    # A refusal that arrives after an order exists is old news.
    if finding.work_order_id is not None:
        return
    finding.work_order_status = REFUSED_STATUS
    finding.work_order_reason = reason
    if finding.status == FindingStatus.WORK_ORDERED.value:
        move_finding(finding, FindingStatus.OPEN)


def _changed(finding: Finding, payload: WorkOrderChanged) -> None:
    stored = finding.work_order_version
    if stored is not None and (payload.version or 0) <= stored:
        return
    finding.work_order_id = payload.order_id
    finding.work_order_number = (
        None if payload.order_number is None else str(payload.order_number)[:40]
    )
    finding.work_order_status = payload.status
    finding.work_order_version = payload.version
    finding.work_order_reason = payload.reason
    if finding.status == FindingStatus.OPEN.value:
        move_finding(finding, FindingStatus.WORK_ORDERED)
