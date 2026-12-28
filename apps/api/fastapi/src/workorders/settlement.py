"""Authoritative release check for a linked source."""

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import product_hooks

from .models import WorkOrder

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
    # A row that this transaction read before the lock may be old: read columns.
    rows = await session.execute(
        select(
            WorkOrder.id,
            WorkOrder.status,
            WorkOrder.version,
            WorkOrder.announced_version,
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
    # An edit of done work raises the version without telling the source, so ask
    # whether the source knows the last news, not the last version.
    return version == (order.announced_version or order.version)


def register() -> None:
    product_hooks.register_order_settlement(is_settled)
