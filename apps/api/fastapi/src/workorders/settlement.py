"""Authoritative release check for a linked source."""

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.organisations import product_hooks

from .models import WorkOrder, WorkOrderEvent, WorkOrderStep

_SETTLED = ("done", "closed", "cancelled")


async def is_settled(
    session: AsyncSession,
    org: str,
    kind: str,
    source: str,
    order_id: str | None,
    version: int | None,
    lock: bool,
) -> bool:
    if lock:
        # Opening, reopening and sending back all take this lock before writing.
        # None of those paths locks the source product's rows.
        from . import service

        await service.lock_source(session, org, kind, source)
    # An edit of done work increments the version without announcing a new repair.
    # Read these edits and the current version in one snapshot. Subtracting only
    # edits after the latest completion still requires news of that completion.
    completion = aliased(WorkOrderEvent)
    completed_at = (
        select(func.max(completion.created_at))
        .where(
            completion.organisation_id == org,
            completion.order_id == WorkOrder.id,
            completion.what == WorkOrderStep.COMPLETED.value,
        )
        .correlate(WorkOrder)
        .scalar_subquery()
    )
    edits = (
        select(func.count())
        .select_from(WorkOrderEvent)
        .where(
            WorkOrderEvent.organisation_id == org,
            WorkOrderEvent.order_id == WorkOrder.id,
            WorkOrderEvent.what == WorkOrderStep.EDITED.value,
            WorkOrderEvent.created_at > completed_at,
        )
        .correlate(WorkOrder)
        .scalar_subquery()
    )
    rows = await session.execute(
        select(
            WorkOrder.id, WorkOrder.status, WorkOrder.version, edits.label("edits")
        ).where(
            WorkOrder.organisation_id == org,
            WorkOrder.source_kind == kind,
            WorkOrder.source_id == source,
            or_(
                WorkOrder.id == order_id,
                WorkOrder.status.not_in(("closed", "cancelled")),
            ),
        )
    )
    orders = rows.all()
    if order_id is None:
        return not orders
    if len(orders) != 1 or version is None:
        return False
    order = orders[0]
    if order.id != order_id or order.status not in _SETTLED:
        return False
    if order.status == "done":
        return order.version - order.edits <= version <= order.version
    return order.version == version


def register() -> None:
    product_hooks.register_order_settlement(is_settled)
