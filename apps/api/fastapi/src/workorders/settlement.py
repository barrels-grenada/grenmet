"""Authoritative release check for a linked source."""

import uuid
from collections.abc import Collection
from datetime import datetime

from sqlalchemy import ColumnElement, and_, cast, exists, or_, select, union
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.audit.models import AuditEntry
from src.organisations import product_hooks

from .models import (
    WorkOrder,
    WorkOrderAsset,
    WorkOrderCheck,
    WorkOrderEvent,
    WorkOrderLine,
    WorkOrderRequest,
    WorkOrderStatus,
    WorkOrderStep,
)

_SETTLED = ("done", "closed", "cancelled")
_WORKED = (
    WorkOrderStep.STARTED.value,
    WorkOrderStep.RESUMED.value,
    WorkOrderStep.COMPLETED.value,
)
_BACK = (WorkOrderStep.SENT_BACK.value, WorkOrderStep.REOPENED.value)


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


async def current_assignment(
    session: AsyncSession,
    org: str,
    kind: str,
    source: str,
    lock: bool,
) -> product_hooks.OrderAssignment | None:
    if lock:
        from . import service

        await service.lock_source(session, org, kind, source)
    query = (
        select(WorkOrder.status, WorkOrder.assigned_to, WorkOrder.number)
        .where(
            WorkOrder.organisation_id == org,
            WorkOrder.source_kind == kind,
            WorkOrder.source_id == source,
        )
        .order_by(
            WorkOrder.status.not_in(("closed", "cancelled")).desc(),
            WorkOrder.created_at.desc(),
            WorkOrder.id.desc(),
        )
        .limit(1)
    )
    if lock:
        query = query.with_for_update()
    row = (await session.execute(query)).one_or_none()
    return (row.status, row.assigned_to, row.number) if row else None


async def completed_since(
    session: AsyncSession,
    org: str,
    kind: str,
    source: str,
    user_id: uuid.UUID,
    since: datetime | None,
    lock: bool,
) -> bool:
    """Count every completion, including work that was sent back."""
    orders = select(WorkOrder.id).where(
        WorkOrder.organisation_id == org,
        WorkOrder.source_kind == kind,
        WorkOrder.source_id == source,
    )
    if lock:
        from . import service

        await service.lock_source(session, org, kind, source)
        # Completion holds the order row. Read its history after acquiring that lock.
        await session.execute(
            orders.where(
                WorkOrder.status.not_in(("closed", "cancelled"))
            ).with_for_update()
        )
    completed = select(WorkOrderEvent.id).where(
        WorkOrderEvent.organisation_id == org,
        WorkOrderEvent.order_id.in_(orders),
        WorkOrderEvent.what == WorkOrderStep.COMPLETED.value,
        WorkOrderEvent.by == user_id,
    )
    if since is not None:
        completed = completed.where(
            or_(WorkOrderEvent.at > since, WorkOrderEvent.created_at > since)
        )
    return await session.scalar(completed.limit(1)) is not None


def _stands(done: type[WorkOrderEvent]) -> ColumnElement[bool]:
    """Work was reported done, and was neither sent back nor opened again since."""
    back = aliased(WorkOrderEvent)
    return and_(
        done.what == WorkOrderStep.COMPLETED.value,
        ~exists().where(
            back.order_id == done.order_id,
            back.what.in_(_BACK),
            back.created_at > done.created_at,
        ),
    )


def _worked_on(user_id: uuid.UUID) -> ColumnElement[bool]:
    """A comment or a photo is no work: whoever checks may write one too."""
    step = aliased(WorkOrderEvent)
    return or_(
        WorkOrder.assigned_to == user_id,
        exists().where(
            step.order_id == WorkOrder.id, step.by == user_id, step.what.in_(_WORKED)
        ),
        exists().where(
            WorkOrderCheck.order_id == WorkOrder.id, WorkOrderCheck.done_by == user_id
        ),
        exists().where(
            WorkOrderLine.order_id == WorkOrder.id,
            WorkOrderLine.author_id == user_id,
            or_(WorkOrderLine.minutes.is_not(None), WorkOrderLine.part.is_not(None)),
        ),
    )


async def unnamed_work(
    session: AsyncSession,
    org: str,
    kind: str,
    sources: Collection[str],
    user_id: uuid.UUID,
) -> set[str]:
    """Sources this person worked for, where no later finished work names another.

    That is a cancelled order they had at the end or worked on, or an order they
    finished after the newest one was: an old order can be opened again, and the source
    follows only the newest. So this goes by the history, not by when an order was made.
    A team has no members here, so an order it never started bars nobody."""
    ended, finished, later = (aliased(WorkOrderEvent) for _ in range(3))
    other, newer = aliased(WorkOrder), aliased(WorkOrder)
    here = (
        WorkOrder.organisation_id == org,
        WorkOrder.source_kind == kind,
        WorkOrder.source_id.in_(sources),
    )
    newest = (
        select(newer.id)
        .where(
            newer.organisation_id == org,
            newer.source_kind == kind,
            newer.source_id == WorkOrder.source_id,
        )
        .order_by(newer.created_at.desc(), newer.id.desc())
        .limit(1)
        .correlate(WorkOrder)
        .scalar_subquery()
    )
    cancelled = (
        select(WorkOrder.source_id)
        .join(ended, ended.order_id == WorkOrder.id)
        .where(
            *here,
            WorkOrder.status == WorkOrderStatus.CANCELLED.value,
            ended.what == WorkOrderStep.CANCELLED.value,
            _worked_on(user_id),
            ~exists().where(
                other.organisation_id == org,
                other.source_kind == kind,
                other.source_id == WorkOrder.source_id,
                later.order_id == other.id,
                _stands(later),
                later.created_at > ended.created_at,
            ),
        )
    )
    done = (
        select(WorkOrder.source_id)
        .join(finished, finished.order_id == WorkOrder.id)
        .where(
            *here,
            finished.by == user_id,
            _stands(finished),
            ~exists().where(
                later.order_id == newest,
                _stands(later),
                later.created_at > finished.created_at,
            ),
        )
    )
    found = await session.scalars(union(cancelled, done))
    return {source for source in found if source is not None}


async def active_asset_exists(
    session: AsyncSession, organisation_id: str, asset_id: str
) -> bool:
    asset = await session.scalar(
        select(WorkOrderAsset.id)
        .where(
            WorkOrderAsset.organisation_id == organisation_id,
            WorkOrderAsset.id == asset_id,
            WorkOrderAsset.in_service.is_(True),
        )
        .with_for_update(read=True)
    )
    return asset is not None


def register() -> None:
    product_hooks.register_asset_check(active_asset_exists)
    product_hooks.register_order_assignment(current_assignment)
    product_hooks.register_order_completion(completed_since)
    product_hooks.register_unnamed_work(unnamed_work)
    product_hooks.register_order_settlement(is_settled)
