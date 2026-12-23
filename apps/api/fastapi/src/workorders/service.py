"""Organisation-scoped maintenance. Callers own the transaction."""

import logging
import uuid
from collections.abc import Sequence
from datetime import date, datetime

from sqlalchemy import Select, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.exceptions import AppValidationError, NotFoundError
from src.organisations import service as organisations
from src.pagination import PaginationParams
from src.storage import uploads
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from . import schemas, transitions
from .exceptions import WorkOrderConflictError
from .models import (
    WorkOrder,
    WorkOrderAsset,
    WorkOrderCheck,
    WorkOrderCounter,
    WorkOrderLine,
    WorkOrderRow,
    WorkOrderSchedule,
    WorkOrderStatus,
    WorkOrderTemplate,
)

logger = logging.getLogger(__name__)


async def by_id[T: WorkOrderRow](
    session: AsyncSession,
    model: type[T],
    org: str,
    record_id: str,
    *,
    lock: bool = False,
) -> T:
    if "\x00" in record_id:  # PostgreSQL refuses it, and no id holds one.
        raise NotFoundError()
    query = select(model).where(model.organisation_id == org, model.id == record_id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    row = await session.scalar(query)
    if row is None:
        raise NotFoundError()
    return row


async def page[T: WorkOrderRow](
    session: AsyncSession,
    query: Select[tuple[T]],
    model: type[T],
    pagination: PaginationParams,
) -> tuple[Sequence[T], int]:
    count = await session.scalar(select(func.count()).select_from(query.subquery()))
    rows = await session.scalars(
        query.order_by(model.created_at.desc(), model.id.desc())
        .offset(pagination.skip)
        .limit(pagination.limit)
    )
    return rows.all(), count or 0


async def list_orders(
    session: AsyncSession,
    org: str,
    pagination: PaginationParams,
    *,
    status: WorkOrderStatus | None,
    assignee: uuid.UUID | None,
    late: bool,
    asset_id: str | None,
    number: str | None,
    q: str | None,
) -> tuple[Sequence[WorkOrder], int]:
    query = select(WorkOrder).where(WorkOrder.organisation_id == org)
    if status is not None:
        query = query.where(WorkOrder.status == status.value)
    if assignee is not None:
        query = query.where(WorkOrder.assigned_to == assignee)
    if late:
        query = query.where(
            WorkOrder.due_at < utc_now(),
            WorkOrder.status.not_in(("done", "closed", "cancelled")),
        )
    if asset_id is not None:
        query = query.where(WorkOrder.asset_id == asset_id)
    if number is not None:
        query = query.where(WorkOrder.number == number)
    if q:
        query = query.where(
            WorkOrder.number.icontains(q, autoescape=True)
            | WorkOrder.title.icontains(q, autoescape=True)
            | WorkOrder.description.icontains(q, autoescape=True)
            | WorkOrder.place.icontains(q, autoescape=True)
        )
    return await page(session, query, WorkOrder, pagination)


async def list_assets(
    session: AsyncSession, org: str, pagination: PaginationParams, q: str | None
) -> tuple[Sequence[WorkOrderAsset], int]:
    query = select(WorkOrderAsset).where(WorkOrderAsset.organisation_id == org)
    if q:
        query = query.where(
            WorkOrderAsset.name.icontains(q, autoescape=True)
            | WorkOrderAsset.code.icontains(q, autoescape=True)
            | WorkOrderAsset.place.icontains(q, autoescape=True)
        )
    return await page(session, query, WorkOrderAsset, pagination)


async def asset_by_code(session: AsyncSession, org: str, code: str) -> WorkOrderAsset:
    if "\x00" in code:
        raise NotFoundError()
    asset = await session.scalar(
        select(WorkOrderAsset).where(
            WorkOrderAsset.organisation_id == org, WorkOrderAsset.code == code.upper()
        )
    )
    if asset is None:
        raise NotFoundError()
    return asset


async def create_asset(
    session: AsyncSession, org: str, body: schemas.WorkOrderAssetCreate
) -> WorkOrderAsset:
    asset = WorkOrderAsset(
        organisation_id=org, **body.model_dump(exclude={"code"}), code=body.code.upper()
    )
    session.add(asset)
    try:
        await session.flush()
    except IntegrityError as exc:
        if getattr(exc.orig, "sqlstate", None) != "23505":
            raise
        raise WorkOrderConflictError("Asset code already in use") from exc
    return asset


async def update_asset(
    session: AsyncSession, org: str, asset_id: str, body: schemas.WorkOrderAssetUpdate
) -> WorkOrderAsset:
    asset = await by_id(session, WorkOrderAsset, org, asset_id, lock=True)
    for key, value in body.model_dump(exclude_unset=True).items():
        if value is None and key != "note":
            raise AppValidationError("Only the note can be cleared")
        setattr(asset, key, value)
    await session.flush()
    return asset


async def active_asset(
    session: AsyncSession, org: str, asset_id: str
) -> WorkOrderAsset:
    # The schedule job and manual reports may both need the same yearly counter.
    # Share the asset lock with them while excluding concurrent retirement.
    asset = await session.scalar(
        select(WorkOrderAsset)
        .where(WorkOrderAsset.organisation_id == org, WorkOrderAsset.id == asset_id)
        .with_for_update(read=True)
        .execution_options(populate_existing=True)
    )
    if asset is None:
        raise NotFoundError()
    if not asset.in_service:
        raise WorkOrderConflictError("Asset is out of service")
    return asset


async def create_template(
    session: AsyncSession, org: str, body: schemas.WorkOrderTemplateCreate
) -> WorkOrderTemplate:
    template = WorkOrderTemplate(organisation_id=org, **body.model_dump(mode="json"))
    session.add(template)
    await session.flush()
    return template


async def _number(session: AsyncSession, org: str, year: int) -> str:
    number = await session.scalar(
        insert(WorkOrderCounter)
        .values(organisation_id=org, year=year, last_number=1)
        .on_conflict_do_update(
            index_elements=["organisation_id", "year"],
            set_={"last_number": WorkOrderCounter.last_number + 1},
        )
        .returning(WorkOrderCounter.last_number)
    )
    return f"WO-{year}-{int(number or 0):04d}"


async def open_order(
    session: AsyncSession,
    org: str,
    *,
    title: str,
    description: str,
    priority: str,
    place: str,
    category: str = "Maintenance",
    place_kind: str | None = None,
    place_id: str | None = None,
    asset_id: str | None = None,
    template: WorkOrderTemplate | None = None,
    requested_by: uuid.UUID | None = None,
    due_at: datetime | None = None,
    source_kind: str | None = None,
    source_id: str | None = None,
    schedule_id: str | None = None,
    scheduled_for: date | None = None,
) -> WorkOrder:
    order = WorkOrder(
        organisation_id=org,
        number=await _number(session, org, local_today().year),
        title=title,
        description=description,
        priority=priority,
        place=place,
        category=category,
        place_kind=place_kind,
        place_id=place_id,
        asset_id=asset_id,
        template_id=template.id if template else None,
        requested_by=requested_by,
        due_at=due_at,
        source_kind=source_kind,
        source_id=source_id,
        schedule_id=schedule_id,
        scheduled_for=scheduled_for,
    )
    session.add(order)
    await session.flush()
    if template:
        for position, item in enumerate(template.checks):
            session.add(
                WorkOrderCheck(
                    organisation_id=org, order_id=order.id, position=position, **item
                )
            )
        await session.flush()
    logger.info(
        "Work order opened", extra={"organisation_id": org, "target_id": order.id}
    )
    return order


async def report(
    session: AsyncSession, org: str, user_id: uuid.UUID, body: schemas.WorkOrderCreate
) -> WorkOrder:
    if body.asset_id:
        await active_asset(session, org, body.asset_id)
    template = (
        await by_id(session, WorkOrderTemplate, org, body.template_id)
        if body.template_id
        else None
    )
    return await open_order(
        session,
        org,
        requested_by=user_id,
        template=template,
        **body.model_dump(exclude={"template_id", "priority"}),
        priority=body.priority.value,
    )


async def details(
    session: AsyncSession, order: WorkOrder
) -> tuple[Sequence[WorkOrderCheck], Sequence[WorkOrderLine]]:
    checks = await session.scalars(
        select(WorkOrderCheck)
        .where(
            WorkOrderCheck.organisation_id == order.organisation_id,
            WorkOrderCheck.order_id == order.id,
        )
        .order_by(WorkOrderCheck.position)
    )
    lines = await session.scalars(
        select(WorkOrderLine)
        .where(
            WorkOrderLine.organisation_id == order.organisation_id,
            WorkOrderLine.order_id == order.id,
        )
        .order_by(WorkOrderLine.created_at, WorkOrderLine.id)
    )
    return checks.all(), lines.all()


async def _locked(
    session: AsyncSession,
    org: str,
    order_id: str,
    version: int,
    *,
    reopen: bool = False,
) -> WorkOrder:
    order = await by_id(session, WorkOrder, org, order_id, lock=True)
    if order.version != version:
        raise WorkOrderConflictError("Work order changed. Reload before editing")
    if not reopen and order.status in ("closed", "cancelled"):
        raise WorkOrderConflictError("Work order is locked")
    return order


async def change_status(
    session: AsyncSession,
    org: str,
    order_id: str,
    version: int,
    target: WorkOrderStatus,
    *,
    assignment: schemas.WorkOrderAssignment | None = None,
) -> WorkOrder:
    order = await _locked(
        session, org, order_id, version, reopen=target == WorkOrderStatus.OPEN
    )
    if assignment:
        if assignment.assigned_to and not await organisations.find_membership(
            session, organisation_id=org, user_id=assignment.assigned_to
        ):
            raise NotFoundError()
        order.assigned_to = assignment.assigned_to
        order.team = assignment.team
    if target == WorkOrderStatus.DONE:
        missing = await session.scalar(
            select(WorkOrderCheck.id)
            .where(
                WorkOrderCheck.organisation_id == org,
                WorkOrderCheck.order_id == order.id,
                WorkOrderCheck.required.is_(True),
                WorkOrderCheck.done_by.is_(None),
            )
            .limit(1)
        )
        if missing is not None:
            raise WorkOrderConflictError("Complete the required checklist items first")
    previous = order.status
    transitions.move_order(order, target)
    order.version += 1
    if order.source_kind is not None and order.status != previous:
        await outbox.enqueue(
            session,
            topic="workorders.changed",
            organisation_id=org,
            dedupe_key=f"{order.id}:{order.version}",
            payload={
                "source_kind": order.source_kind,
                "source_id": order.source_id,
                "work_order_id": order.id,
                "number": order.number,
                "status": order.status,
            },
        )
    await session.flush()
    return order


async def tick(
    session: AsyncSession,
    org: str,
    order_id: str,
    check_id: str,
    user_id: uuid.UUID,
    body: schemas.WorkOrderCheckUpdate,
) -> WorkOrder:
    order = await _locked(session, org, order_id, body.version)
    if order.status == "done":
        raise WorkOrderConflictError("Checklist is locked after completion")
    check = await by_id(session, WorkOrderCheck, org, check_id)
    if check.order_id != order.id:
        raise NotFoundError()
    check.done_by = user_id if body.done else None
    order.version += 1
    await session.flush()
    return order


async def append_line(
    session: AsyncSession,
    org: str,
    order_id: str,
    user_id: uuid.UUID,
    body: schemas.WorkOrderLineCreate
    | schemas.WorkOrderCommentCreate
    | schemas.WorkOrderPhotoCreate,
) -> WorkOrder:
    order = await _locked(session, org, order_id, body.version)
    if isinstance(body, schemas.WorkOrderPhotoCreate):
        if not await uploads.lock_usable(
            session, body.file_id, organisation_id=org, purpose="workorder-photo"
        ):
            raise AppValidationError("Expected a finished maintenance photo")
        photos = select(WorkOrderLine.file_id).where(
            WorkOrderLine.organisation_id == org,
            WorkOrderLine.order_id == order.id,
            WorkOrderLine.file_id.is_not(None),
        )
        ids = (await session.scalars(photos)).all()
        if body.file_id in ids or len(ids) >= 50:
            raise WorkOrderConflictError("Duplicate photo or photo limit reached")
    session.add(
        WorkOrderLine(
            organisation_id=org,
            order_id=order.id,
            author_id=user_id,
            **body.model_dump(exclude={"version"}),
        )
    )
    order.version += 1
    await session.flush()
    return order


async def list_setup[T: (WorkOrderTemplate, WorkOrderSchedule)](
    session: AsyncSession, org: str, model: type[T], pagination: PaginationParams
) -> tuple[Sequence[T], int]:
    return await page(
        session, select(model).where(model.organisation_id == org), model, pagination
    )
