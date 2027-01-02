"""Organisation-scoped maintenance. Callers own the transaction."""

import logging
import uuid
from collections.abc import Mapping, Sequence
from datetime import date, datetime, timedelta
from typing import Any

from sqlalchemy import ColumnElement, Select, and_, case, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.exceptions import AppValidationError, NotFoundError
from src.organisations import grants, members
from src.organisations import service as organisations
from src.pagination import PaginationParams
from src.storage import uploads
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from . import history, holds, messages, schemas, transitions
from .exceptions import CompletedByYouError, WorkOrderConflictError
from .models import (
    WorkOrder,
    WorkOrderAsset,
    WorkOrderCheck,
    WorkOrderCounter,
    WorkOrderEvent,
    WorkOrderLine,
    WorkOrderPriority,
    WorkOrderRow,
    WorkOrderSchedule,
    WorkOrderStatus,
    WorkOrderStep,
    WorkOrderTemplate,
)

logger = logging.getLogger(__name__)

#: The reason in the history when the asking module gives none.
ASKED_AGAIN = "Asked for again: the fault is still there"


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
    # Always the row as it is now: a repeated press waits for the first one to finish.
    query = (
        select(model)
        .where(model.organisation_id == org, model.id == record_id)
        .execution_options(populate_existing=True)
    )
    if lock:
        query = query.with_for_update()
    row = await session.scalar(query)
    if row is None:
        raise NotFoundError()
    return row


async def page[T: WorkOrderRow](
    session: AsyncSession,
    query: Select[tuple[T]],
    model: type[T],
    pagination: PaginationParams,
    first: Sequence[ColumnElement[Any]] = (),
    *,
    newest_first: bool = True,
) -> tuple[Sequence[T], int]:
    count = await session.scalar(select(func.count()).select_from(query.subquery()))
    last = (
        (model.created_at.desc(), model.id.desc())
        if newest_first
        else (model.id.asc(),)
    )
    rows = await session.scalars(
        query.order_by(*first, *last).offset(pagination.skip).limit(pagination.limit)
    )
    return rows.all(), count or 0


ENDED = ("done", "closed", "cancelled")
#: Checks one order can hold.
MAX_CHECKS = 200


def _outstanding() -> ColumnElement[bool]:
    return WorkOrder.status.not_in(ENDED)


def _late(now: datetime) -> ColumnElement[bool]:
    return and_(_outstanding(), WorkOrder.due_at < now)


def _unassigned() -> ColumnElement[bool]:
    return and_(
        _outstanding(), WorkOrder.assigned_to.is_(None), WorkOrder.team.is_(None)
    )


def _sorting(sort: schemas.WorkOrderSort) -> tuple[ColumnElement[Any], ...]:
    """What comes before newest first. Work that is over never hides a late order."""
    over = case((_outstanding(), 0), else_=1)
    due = WorkOrder.due_at.asc().nulls_last()
    if sort == schemas.WorkOrderSort.DUE:
        return over, due
    if sort == schemas.WorkOrderSort.PRIORITY:
        rank = {level.value: place for place, level in enumerate(WorkOrderPriority)}
        return over, case(rank, value=WorkOrder.priority), due
    return ()


async def summary(session: AsyncSession, org: str) -> schemas.WorkOrderSummary:
    now = utc_now()
    by_status = await session.execute(
        select(WorkOrder.status, func.count())
        .where(WorkOrder.organisation_id == org)
        .group_by(WorkOrder.status)
    )
    counts = dict(by_status.tuples().all())
    week, month = now - timedelta(days=8), now - timedelta(days=31)
    row = (
        await session.execute(
            select(
                func.count().filter(_late(now)),
                func.count().filter(_unassigned()),
                func.count().filter(WorkOrder.created_at > week),
                func.count().filter(
                    WorkOrder.created_at <= week, WorkOrder.created_at > month
                ),
                func.count().filter(WorkOrder.created_at <= month),
            ).where(WorkOrder.organisation_id == org, _outstanding())
        )
    ).one()
    return schemas.WorkOrderSummary(
        by_status=schemas.WorkOrderStatusCounts(**counts),
        late=row[0],
        unassigned=row[1],
        to_check=counts.get("done", 0),
        age=schemas.WorkOrderAgeCounts(
            days_0_to_7=row[2], days_8_to_30=row[3], over_30_days=row[4]
        ),
    )


async def list_orders(
    session: AsyncSession,
    org: str,
    pagination: PaginationParams,
    *,
    status: Sequence[WorkOrderStatus],
    assignee: uuid.UUID | None,
    reporter: uuid.UUID | None,
    late: bool,
    exact: Mapping[str, str | None],
    place: str | None,
    q: str | None,
    priorities: Sequence[WorkOrderPriority] = (),
    unassigned: bool = False,
    sort: schemas.WorkOrderSort = schemas.WorkOrderSort.CREATED,
) -> tuple[Sequence[WorkOrder], int]:
    query = select(WorkOrder).where(WorkOrder.organisation_id == org)
    if status:
        query = query.where(WorkOrder.status.in_([s.value for s in status]))
    if assignee is not None:
        query = query.where(WorkOrder.assigned_to == assignee)
    if reporter is not None:
        query = query.where(WorkOrder.requested_by == reporter)
    if late:
        query = query.where(_late(utc_now()))
    if unassigned:
        query = query.where(_unassigned())
    if priorities:
        query = query.where(WorkOrder.priority.in_([p.value for p in priorities]))
    for column, value in exact.items():
        if value is not None:
            query = query.where(getattr(WorkOrder, column) == value)
    if place is not None:
        query = query.where(func.lower(WorkOrder.place) == func.lower(place.strip()))
    if q:
        query = query.where(
            WorkOrder.number.icontains(q, autoescape=True)
            | WorkOrder.title.icontains(q, autoescape=True)
            | WorkOrder.description.icontains(q, autoescape=True)
            | WorkOrder.place.icontains(q, autoescape=True)
        )
    return await page(session, query, WorkOrder, pagination, _sorting(sort))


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


def check_version(row: WorkOrderAsset | WorkOrderSchedule, version: int | None) -> None:
    if version is not None and row.version != version:
        raise WorkOrderConflictError("Record changed. Reload before editing")


async def update_asset(
    session: AsyncSession, org: str, asset_id: str, body: schemas.WorkOrderAssetUpdate
) -> WorkOrderAsset:
    asset = await by_id(session, WorkOrderAsset, org, asset_id, lock=True)
    check_version(asset, body.version)
    changed = False
    for key, value in body.model_dump(exclude_unset=True, exclude={"version"}).items():
        if value is None and key != "note":
            raise AppValidationError("Only the note can be cleared")
        if getattr(asset, key) != value:
            setattr(asset, key, value)
            changed = True
    if changed:
        asset.version += 1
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
    request_id: str | None = None,
    schedule_id: str | None = None,
    scheduled_for: date | None = None,
    latitude: float | None = None,
    longitude: float | None = None,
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
        request_id=request_id,
        schedule_id=schedule_id,
        scheduled_for=scheduled_for,
        latitude=latitude,
        longitude=longitude,
    )
    session.add(order)
    await session.flush()
    history.record(session, order, WorkOrderStep.OPENED, requested_by)
    if template:
        for position, item in enumerate(template.checks):
            session.add(
                WorkOrderCheck(
                    organisation_id=org, order_id=order.id, position=position, **item
                )
            )
        await session.flush()
    await announce(session, order)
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
) -> tuple[Sequence[WorkOrderCheck], Sequence[WorkOrderLine], Sequence[WorkOrderEvent]]:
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
    return checks.all(), lines.all(), await history.of(session, order)


async def announce(
    session: AsyncSession, order: WorkOrder, *, answering: str | None = None
) -> None:
    """Tell the module that asked for this order where it stands.

    ``answering`` is a further request at a version that was announced before; without
    it in the key that answer would count as a repeat and be dropped."""
    if order.source_kind is None or order.source_id is None:
        return
    order.announced_version = order.version
    key = f"{order.id}:{order.version}"
    await messages.publish(
        session,
        messages.WorkOrderChanged(
            organisation_id=order.organisation_id,
            source_kind=order.source_kind,
            source_id=order.source_id,
            request_id=order.request_id,
            order_id=order.id,
            order_number=order.number,
            status=order.status,
            version=order.version,
            reason=order.cancel_reason,
            repaired_by=order.completed_by,
            assigned_to=order.assigned_to,
            team=order.team,
            repaired_at=order.completed_at,
            completions=[
                messages.WorkOrderCompletion(
                    by=done.by, at=done.at, recorded_at=done.created_at
                )
                for done in await history.completions(session, order)
            ],
        ),
        key=key if answering is None else f"{key}:{answering}",
    )


async def _locked(
    session: AsyncSession,
    org: str,
    order_id: str,
    version: int | None,
    *,
    reopen: bool = False,
) -> WorkOrder:
    order = await by_id(session, WorkOrder, org, order_id, lock=True)
    if version is not None and order.version != version:
        raise WorkOrderConflictError("Work order changed. Reload before editing")
    if not reopen and order.status in ("closed", "cancelled"):
        raise WorkOrderConflictError("Work order is locked")
    return order


async def lock_source(
    session: AsyncSession, org: str, source_kind: str, source_id: str
) -> None:
    """One at a time per source, until commit. Taken before any order row lock."""
    key = f"workorders:{org}:{source_kind}:{source_id}"
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtextextended(key, 0)))
    )


async def unfinished_for(
    session: AsyncSession, org: str, source_kind: str, source_id: str
) -> WorkOrder | None:
    """The order of a source that is neither closed nor cancelled, locked."""
    order: WorkOrder | None = await session.scalar(
        select(WorkOrder)
        .where(
            WorkOrder.organisation_id == org,
            WorkOrder.source_kind == source_kind,
            WorkOrder.source_id == source_id,
            WorkOrder.status.not_in(("closed", "cancelled")),
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return order


async def answer_again(
    session: AsyncSession,
    order: WorkOrder,
    request_id: str,
    *,
    reason: str | None = None,
) -> None:
    """A newer request for a source whose order is unfinished gets that order.

    Asking again about work reported done says that it did not help: the order goes
    back to work. Answering "done" again would show an unrepaired fault as repaired."""
    order.request_id = request_id
    if order.status == WorkOrderStatus.DONE.value:
        at = await history.moment(session, order, None)
        transitions.move_order(order, WorkOrderStatus.IN_PROGRESS, actor_id=None, at=at)
        # Words of a person go in a line, as in ``send_back``: as long as they wrote
        # them, and hidden everywhere when a manager hides the line.
        line = None
        if reason is not None:
            line = WorkOrderLine(
                organisation_id=order.organisation_id,
                order_id=order.id,
                text=reason,
                returned=True,
            )
            session.add(line)
            await session.flush()
        history.record(
            session,
            order,
            WorkOrderStep.SENT_BACK,
            None,
            at=at,
            reason=None if line else ASKED_AGAIN,
            line_id=line.id if line else None,
        )
        order.version += 1
    await announce(session, order, answering=request_id)
    await session.flush()


async def _checks(
    session: AsyncSession, order: WorkOrder, *conditions: ColumnElement[bool]
) -> Sequence[WorkOrderCheck]:
    rows = await session.scalars(
        select(WorkOrderCheck).where(
            WorkOrderCheck.organisation_id == order.organisation_id,
            WorkOrderCheck.order_id == order.id,
            *conditions,
        )
    )
    return rows.all()


_STEP_TO = {
    WorkOrderStatus.OPEN: WorkOrderStep.REOPENED,
    WorkOrderStatus.IN_PROGRESS: WorkOrderStep.STARTED,
    WorkOrderStatus.WAITING: WorkOrderStep.PAUSED,
    WorkOrderStatus.DONE: WorkOrderStep.COMPLETED,
    WorkOrderStatus.CLOSED: WorkOrderStep.CLOSED,
    WorkOrderStatus.CANCELLED: WorkOrderStep.CANCELLED,
}
_STEP_OF = {
    ("waiting", "in_progress"): WorkOrderStep.RESUMED,
    ("done", "in_progress"): WorkOrderStep.SENT_BACK,
}


async def change_status(
    session: AsyncSession,
    org: str,
    order_id: str,
    version: int,
    target: WorkOrderStatus,
    *,
    actor_id: uuid.UUID,
    only_from: tuple[WorkOrderStatus, ...] = (),
    reason: str | None = None,
    occurred_at: datetime | None = None,
    line_id: str | None = None,
) -> WorkOrder:
    """Move the order. ``only_from`` narrows the table to what the caller's key covers."""
    reopen = target == WorkOrderStatus.OPEN
    if reopen:
        old = await by_id(session, WorkOrder, org, order_id)
        if old.source_kind is not None and old.source_id is not None:
            await lock_source(session, org, old.source_kind, old.source_id)
            newer = await unfinished_for(session, org, old.source_kind, old.source_id)
            if newer is not None and newer.id != old.id:
                raise WorkOrderConflictError(
                    f"{newer.number} is already open for the same source"
                )
    order = await _locked(session, org, order_id, version, reopen=reopen)
    if only_from and order.status not in only_from:
        raise WorkOrderConflictError("The work order cannot make that change")
    if (
        target == WorkOrderStatus.CLOSED
        and order.status == WorkOrderStatus.DONE.value
        and order.completed_by == actor_id
    ):
        raise CompletedByYouError()
    if target == WorkOrderStatus.DONE and await _checks(
        session,
        order,
        WorkOrderCheck.required.is_(True),
        WorkOrderCheck.done_by.is_(None),
    ):
        raise WorkOrderConflictError("Complete the required checklist items first")
    at = await history.moment(
        session, order, occurred_at, after_ticks=target == WorkOrderStatus.DONE
    )
    what = _STEP_OF.get((order.status, target.value)) or _STEP_TO[target]
    transitions.move_order(order, target, actor_id=actor_id, at=at)
    history.record(
        session,
        order,
        what,
        actor_id,
        at=at,
        occurred_at=occurred_at,
        reason=reason,
        line_id=line_id,
    )
    if target == WorkOrderStatus.CANCELLED:
        order.cancel_reason = reason
    if reopen:
        # Through the ORM, so the history keeps who had ticked each item.
        for check in await _checks(session, order, WorkOrderCheck.done_by.is_not(None)):
            check.done_by = None
            check.done_at = None
            check.done_recorded_at = None
        for check in await _checks(session, order):
            check.changed_at = None
    order.version += 1
    await announce(session, order)
    await session.flush()
    return order


async def start(
    session: AsyncSession,
    org: str,
    order_id: str,
    actor_id: uuid.UUID,
    body: schemas.WorkOrderMove,
) -> WorkOrder:
    """Start or resume. Done work goes back only through ``send_back``."""
    return await change_status(
        session,
        org,
        order_id,
        body.version,
        WorkOrderStatus.IN_PROGRESS,
        actor_id=actor_id,
        only_from=(WorkOrderStatus.ASSIGNED, WorkOrderStatus.WAITING),
        occurred_at=body.occurred_at,
    )


async def pause(
    session: AsyncSession,
    org: str,
    order_id: str,
    actor_id: uuid.UUID,
    body: schemas.WorkOrderPause,
) -> WorkOrder:
    order = await change_status(
        session,
        org,
        order_id,
        body.version,
        WorkOrderStatus.WAITING,
        actor_id=actor_id,
        reason=body.reason,
        occurred_at=body.occurred_at,
    )
    order.waiting_reason = body.reason
    order.waiting_until = body.waiting_until
    await session.flush()
    return order


async def send_back(
    session: AsyncSession,
    org: str,
    order_id: str,
    actor_id: uuid.UUID,
    body: schemas.WorkOrderReason,
) -> WorkOrder:
    """Done work that is not right goes back in progress; the reason joins its lines."""
    order = await by_id(session, WorkOrder, org, order_id)
    if order.source_kind is not None and order.source_id is not None:
        await lock_source(session, org, order.source_kind, order.source_id)
    line = WorkOrderLine(
        organisation_id=org,
        order_id=order_id,
        author_id=actor_id,
        text=body.reason,
        returned=True,
    )
    # A refused move rolls the line back with it.
    session.add(line)
    await session.flush()
    return await change_status(
        session,
        org,
        order_id,
        body.version,
        WorkOrderStatus.IN_PROGRESS,
        actor_id=actor_id,
        only_from=(WorkOrderStatus.DONE,),
        line_id=line.id,
    )


async def assign(
    session: AsyncSession,
    org: str,
    order_id: str,
    actor_id: uuid.UUID,
    body: schemas.WorkOrderAssignment,
    *,
    only_open: bool = False,
) -> WorkOrder:
    """Give open work to a person or team, or change who has it until it is done."""
    if body.assigned_to is not None:
        await grants.hold_accounts(session, body.assigned_to)
    order = await _locked(session, org, order_id, body.version)
    if only_open and order.status != WorkOrderStatus.OPEN.value:
        raise WorkOrderConflictError("Only an open work order can be taken")
    if order.status == WorkOrderStatus.DONE.value:
        raise WorkOrderConflictError("The work is done")
    if body.assigned_to and not await organisations.find_membership(
        session, organisation_id=org, user_id=body.assigned_to
    ):
        raise NotFoundError()
    order.assigned_to = body.assigned_to
    order.team = body.team
    was_open = order.status == WorkOrderStatus.OPEN.value
    if was_open:
        transitions.move_order(
            order, WorkOrderStatus.ASSIGNED, actor_id=actor_id, at=utc_now()
        )
    history.record(
        session,
        order,
        WorkOrderStep.ASSIGNED if was_open else WorkOrderStep.REASSIGNED,
        actor_id,
    )
    order.version += 1
    await announce(session, order)
    await session.flush()
    return order


async def take(
    session: AsyncSession,
    org: str,
    order_id: str,
    user_id: uuid.UUID,
    body: schemas.WorkOrderVersion,
) -> WorkOrder:
    """Give an open order to oneself. Work that somebody has is only given over by
    ``assign``."""
    return await assign(
        session,
        org,
        order_id,
        user_id,
        schemas.WorkOrderAssignment(version=body.version, assigned_to=user_id),
        only_open=True,
    )


async def _add_checks(
    session: AsyncSession, order: WorkOrder, body: schemas.WorkOrderEdit
) -> None:
    if order.status == WorkOrderStatus.DONE.value:
        raise WorkOrderConflictError("Checklist is locked after completion")
    if body.template_id:
        template = await by_id(
            session, WorkOrderTemplate, order.organisation_id, body.template_id
        )
        items: list[dict[str, Any]] = list(template.checks)
        order.template_id = order.template_id or template.id
    else:
        items = [check.model_dump() for check in body.checks or ()]
    present = await _checks(session, order)
    if len(present) + len(items) > MAX_CHECKS:
        raise WorkOrderConflictError(f"An order holds at most {MAX_CHECKS} checks")
    begin = max((check.position for check in present), default=-1) + 1
    for position, item in enumerate(items, start=begin):
        session.add(
            WorkOrderCheck(
                organisation_id=order.organisation_id,
                order_id=order.id,
                position=position,
                **item,
            )
        )


async def edit(
    session: AsyncSession,
    org: str,
    order_id: str,
    actor_id: uuid.UUID,
    body: schemas.WorkOrderEdit,
) -> WorkOrder:
    order = await _locked(session, org, order_id, body.version)
    changes = body.model_dump(
        include={"title", "due_at", "asset_id"}, exclude_unset=True
    )
    if "title" in changes:
        order.title = changes["title"]
    if body.priority is not None:
        order.priority = body.priority.value
    if "due_at" in changes:
        order.due_at = changes["due_at"]
    if body.description is not None:
        order.description = body.description
    if body.place is not None:
        order.place = body.place
        order.place_kind = None
        order.place_id = None
    if "asset_id" in changes:
        if body.asset_id is not None and body.asset_id != order.asset_id:
            await active_asset(session, org, body.asset_id)
        order.asset_id = body.asset_id
    if body.template_id or body.checks:
        await _add_checks(session, order, body)
    history.record(session, order, WorkOrderStep.EDITED, actor_id)
    order.version += 1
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
    """Set one item. Like a line it does not raise the version. The newest change
    counts, whatever the order in which phones deliver them. A change made before the
    order was opened again does not count: ``opening`` says so, or the clock."""
    order = await _locked(session, org, order_id, None)
    check = await by_id(session, WorkOrderCheck, org, check_id)
    if check.order_id != order.id:
        raise NotFoundError()
    now = utc_now()
    claimed = body.occurred_at
    if claimed is None or claimed > now:
        claimed = now
    same = (check.done_by is not None) == body.done
    if body.opening is None:
        opened = await history.last_opened(session, order)
        if opened is not None and claimed < opened:
            return order
    elif body.opening != history.opening(await history.of(session, order)):
        if same:
            return order
        raise WorkOrderConflictError(
            "The work order was opened again meanwhile. Read it before you tick"
        )
    if check.changed_at is not None and claimed < check.changed_at:
        return order
    if same:
        check.changed_at = claimed
        await session.flush()
        return order
    if order.status == WorkOrderStatus.DONE.value:
        raise WorkOrderConflictError("Checklist is locked after completion")
    at = await history.moment(session, order, body.occurred_at)
    check.done_by = user_id if body.done else None
    check.done_at = at if body.done else None
    check.done_recorded_at = now if body.done else None
    check.changed_at = claimed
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
    """Add to the history. Two people may do so at once, so no version is asked."""
    order = await _locked(session, org, order_id, None)
    if isinstance(body, schemas.WorkOrderPhotoCreate):
        if not await uploads.lock_usable(
            session, body.file_id, organisation_id=org, purpose="workorder-photo"
        ):
            raise AppValidationError("Expected a finished maintenance photo")
        if await holds.is_held(session, org, body.file_id):
            raise WorkOrderConflictError("This photo was hidden. Upload another one")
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
            **body.model_dump(),
        )
    )
    await session.flush()
    return order


async def hide_line(
    session: AsyncSession,
    org: str,
    order_id: str,
    line_id: str,
    actor_id: uuid.UUID,
    reason: str,
) -> WorkOrder:
    """Take a line out of view, also on a locked order: a wrong photo or a name in a
    comment must be removable at any time. That a line stood here stays visible."""
    order = await by_id(session, WorkOrder, org, order_id, lock=True)
    line = await by_id(session, WorkOrderLine, org, line_id, lock=True)
    if line.order_id != order.id:
        raise NotFoundError()
    if line.hidden_at is not None:
        raise WorkOrderConflictError("The line is hidden already")
    line.hidden_by = actor_id
    line.hidden_at = utc_now()
    line.hidden_reason = reason
    line.hidden_file_id, line.file_id = line.file_id, None
    await session.flush()
    return order


async def assignees(
    session: AsyncSession, org: str, pagination: PaginationParams
) -> tuple[list[tuple[uuid.UUID, str | None]], int]:
    """Everyone an order can be given to: the active members, by name only."""
    rows, count = await members.list_members_of(session, org, pagination)
    return [(user.id, shown_names.name_of(user)) for _, user in rows], count


async def list_templates(
    session: AsyncSession, org: str, pagination: PaginationParams
) -> tuple[Sequence[WorkOrderTemplate], int]:
    query = select(WorkOrderTemplate).where(WorkOrderTemplate.organisation_id == org)
    return await page(session, query, WorkOrderTemplate, pagination)
