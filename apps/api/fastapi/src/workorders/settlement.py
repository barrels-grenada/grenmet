"""Authoritative release check for a linked source."""

from sqlalchemy import cast, or_, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.organisations import product_hooks

from .models import WorkOrder, WorkOrderRequest

_SETTLED = ("done", "closed", "cancelled")


async def _last_settled_version(
    session: AsyncSession, org: str, order_id: str, status: str
) -> int | None:
    """The version at the last transition to this state, independent of edits."""
    entries = await session.scalars(
        select(AuditEntry.changes).where(
            AuditEntry.entity_type == "platform_organisation",
            AuditEntry.entity_id == org,
            AuditEntry.record_type == "work_order",
            AuditEntry.record_id == order_id,
            cast(AuditEntry.changes, JSONB).contains(
                [{"field": "status", "new": status}]
            ),
        )
    )
    return max(
        (
            change["new"]
            for changes in entries
            for change in changes
            if change["field"] == "version"
        ),
        default=None,
    )


async def is_settled(
    session: AsyncSession,
    org: str,
    kind: str,
    source: str,
    order_id: str | None,
    version: int | None,
    lock: bool,
    request_id: str | None = None,
) -> bool:
    if lock:
        # Opening, reopening and sending back all take this lock before writing.
        # None of those paths locks the source product's rows.
        from . import service

        await service.lock_source(session, org, kind, source)
    if order_id is None and request_id is not None:
        order_id = await session.scalar(
            select(WorkOrderRequest.order_id).where(
                WorkOrderRequest.organisation_id == org,
                WorkOrderRequest.source_kind == kind,
                WorkOrderRequest.source_id == source,
                WorkOrderRequest.request_id == request_id,
            )
        )
        if order_id is None and version is not None:
            return False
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
    if order.announced_version is not None:
        # A version equal to the present one is the last news too: an image from before
        # this column raises the version and tells the source without setting it.
        return version in (order.announced_version, order.version)
    if version == order.version:
        return True
    # Before announced_version, status transitions still recorded their version.
    # A version from before the last transition could name a different repairer.
    settled = await _last_settled_version(session, org, order.id, order.status)
    return settled is not None and settled <= version < order.version


def register() -> None:
    product_hooks.register_order_settlement(is_settled)
