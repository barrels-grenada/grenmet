"""The steps of an order, and which time counts for each."""

import uuid
from collections.abc import Sequence
from datetime import datetime
from typing import Any

from sqlalchemy import Row, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.utils.datetime import utc_now

from .models import WorkOrder, WorkOrderCheck, WorkOrderEvent, WorkOrderStep

#: Notes beside the work; the time of a later step does not depend on them.
_ASIDE = (
    WorkOrderStep.REASSIGNED,
    WorkOrderStep.EDITED,
    WorkOrderStep.FINDING_SOLVED,
    WorkOrderStep.FINDING_CHANGED,
    WorkOrderStep.FINDING_ACCEPTED,
)


async def moment(
    session: AsyncSession,
    order: WorkOrder,
    phone: datetime | None,
    *,
    after_ticks: bool = False,
) -> datetime:
    """The phone's time when it is plausible: not in the future and not before the
    step before it. Otherwise the server's. ``after_ticks`` counts the checklist too."""
    now = utc_now()
    if phone is None or phone > now:
        return now
    before = [
        await session.scalar(
            select(func.max(WorkOrderEvent.at)).where(
                WorkOrderEvent.organisation_id == order.organisation_id,
                WorkOrderEvent.order_id == order.id,
                WorkOrderEvent.what.not_in([step.value for step in _ASIDE]),
            )
        )
    ]
    if after_ticks:
        before.append(
            await session.scalar(
                select(func.max(WorkOrderCheck.done_at)).where(
                    WorkOrderCheck.organisation_id == order.organisation_id,
                    WorkOrderCheck.order_id == order.id,
                )
            )
        )
    return now if any(at is not None and phone < at for at in before) else phone


async def last_opened(session: AsyncSession, order: WorkOrder) -> datetime | None:
    """When it was opened again, by the server's clock; ``None`` if it never was."""
    at: datetime | None = await session.scalar(
        select(func.max(WorkOrderEvent.created_at)).where(
            WorkOrderEvent.organisation_id == order.organisation_id,
            WorkOrderEvent.order_id == order.id,
            WorkOrderEvent.what == WorkOrderStep.REOPENED.value,
        )
    )
    return at


def record(
    session: AsyncSession,
    order: WorkOrder,
    what: WorkOrderStep,
    by: uuid.UUID | None,
    *,
    at: datetime | None = None,
    occurred_at: datetime | None = None,
    reason: str | None = None,
    line_id: str | None = None,
) -> None:
    now = utc_now()
    session.add(
        WorkOrderEvent(
            organisation_id=order.organisation_id,
            order_id=order.id,
            what=what.value,
            by=by,
            at=at or now,
            created_at=now,
            occurred_at=occurred_at,
            reason=reason,
            line_id=line_id,
        )
    )


async def completions(session: AsyncSession, order: WorkOrder) -> Sequence[Row[Any]]:
    """Who completed the order and when, first to last, with the step just taken."""
    await session.flush()
    rows = await session.execute(
        select(WorkOrderEvent.by, WorkOrderEvent.at, WorkOrderEvent.created_at)
        .where(
            WorkOrderEvent.organisation_id == order.organisation_id,
            WorkOrderEvent.order_id == order.id,
            WorkOrderEvent.what == WorkOrderStep.COMPLETED.value,
            WorkOrderEvent.by.is_not(None),
        )
        .order_by(WorkOrderEvent.created_at, WorkOrderEvent.id)
    )
    return rows.all()


def opening(events: Sequence[WorkOrderEvent]) -> int:
    """Which opening of the order this is: every reopening clears the checklist."""
    return 1 + sum(event.what == WorkOrderStep.REOPENED.value for event in events)


async def of(session: AsyncSession, order: WorkOrder) -> Sequence[WorkOrderEvent]:
    rows = await session.scalars(
        select(WorkOrderEvent)
        .where(
            WorkOrderEvent.organisation_id == order.organisation_id,
            WorkOrderEvent.order_id == order.id,
        )
        .order_by(WorkOrderEvent.created_at, WorkOrderEvent.id)
    )
    return rows.all()
