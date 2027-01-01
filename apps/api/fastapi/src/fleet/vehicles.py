"""Compute driving advice at read time. Lock the vehicle before any change."""

from datetime import date, datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import Select, and_, case, func, or_, select
from sqlalchemy.dialects.postgresql import array
from sqlalchemy.ext.asyncio import AsyncSession

from src import seen
from src.exceptions import NotFoundError
from src.organisations import grants, product_hooks
from src.organisations.dependencies import OrgContext
from src.pagination import PaginatedResponse, PaginationParams
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from . import messages, notifications, people, service, transitions, work_orders
from . import schemas as s
from .models import Defect, Vehicle, VehicleCheck, VehicleEvent
from .transitions import Conflict


def driving(org: str, today: date) -> Select[Any]:
    """One pure query for advice, filters and counts, using the latest effective check."""
    checks = (
        select(
            VehicleCheck.vehicle_id,
            VehicleCheck.checked_by,
            VehicleCheck.effective_at,
            VehicleCheck.result,
        )
        .join(
            Vehicle,
            and_(
                Vehicle.id == VehicleCheck.vehicle_id,
                Vehicle.organisation_id == VehicleCheck.organisation_id,
            ),
        )
        .where(
            VehicleCheck.organisation_id == org,
            VehicleCheck.check_day == today,
            # Not a comparison of times: the clock of a phone can be ahead or behind.
            VehicleCheck.release_id.is_not_distinct_from(Vehicle.release_id),
        )
        .distinct(VehicleCheck.vehicle_id)
        .order_by(
            VehicleCheck.vehicle_id,
            VehicleCheck.effective_at.desc(),
            VehicleCheck.received_at.desc(),
            VehicleCheck.id.desc(),
        )
        .subquery()
    )
    stops = {
        "blocked": Vehicle.status == "blocked",
        "retired": Vehicle.status == "retired",
        "licence_ended": Vehicle.licence_until < today,
        "insurance_ended": Vehicle.insurance_until < today,
        "failed_today": checks.c.result == "failed",
    }
    missing = checks.c.vehicle_id.is_(None)
    advice = case((or_(*stops.values()), "no"), (missing, "check_first"), else_="yes")
    reasons = func.array_remove(
        array(
            [
                case((condition, name))
                for name, condition in {**stops, "not_checked_today": missing}.items()
            ]
        ),
        None,
    )
    return (
        select(
            Vehicle,
            advice.label("drive"),
            reasons.label("reasons"),
            func.coalesce(Vehicle.service_due_on < today, False).label(
                "service_overdue"
            ),
            checks.c.checked_by,
            checks.c.effective_at.label("checked_at"),
            checks.c.result,
        )
        .outerjoin(checks, checks.c.vehicle_id == Vehicle.id)
        .where(Vehicle.organisation_id == org)
    )


async def search(
    session: AsyncSession,
    org: OrgContext,
    paging: PaginationParams,
    *,
    vehicle_id: UUID | None = None,
    kind: s.Kind | None = None,
    status: s.VehicleStatus | None = None,
    q: str | None = None,
    drive: s.Drive | None = None,
    today: bool = False,
) -> PaginatedResponse[s.VehiclePublic]:
    query = driving(org.organisation_id, local_today())
    if vehicle_id:
        query = query.where(Vehicle.id == vehicle_id)
    if kind:
        query = query.where(Vehicle.kind == kind)
    if status:
        query = query.where(Vehicle.status == status)
    if today:
        query = query.where(Vehicle.status != "retired")
    if q:
        query = query.where(
            or_(
                *(
                    field.icontains(q, autoescape=True)
                    for field in (Vehicle.name, Vehicle.number, Vehicle.registration)
                )
            )
        )
    if drive:
        query = query.where(query.selected_columns.drive == drive)
    count = await session.scalar(select(func.count()).select_from(query.subquery()))
    rows = await session.execute(
        query.order_by(Vehicle.number, Vehicle.id)
        .offset(paging.skip)
        .limit(paging.size)
    )
    data = []
    for vehicle, advice, reasons, overdue, who, when, result in rows:
        data.append(
            s.VehiclePublic.model_validate(
                {
                    **vars(vehicle),
                    "drive": advice,
                    "reasons": reasons,
                    "service_overdue": overdue,
                    "checked_by": who,
                    "checked_at": when,
                    "result": result,
                }
            )
        )
    await people.fill_names(session, data)
    return PaginatedResponse(
        data=data, count=count or 0, page=paging.page, size=paging.size
    )


async def detail(
    session: AsyncSession, org: OrgContext, vehicle_id: UUID
) -> s.VehiclePublic:
    rows = await search(session, org, PaginationParams(size=1), vehicle_id=vehicle_id)
    if not rows.data:
        raise NotFoundError(service.NOT_FOUND)
    found = rows.data[0]
    if found.status == "blocked" and "fleet.vehicles.release" in (
        await grants.effective_keys(session, membership=org.membership)
    ):
        vehicle = await service.get(session, Vehicle, org.organisation_id, vehicle_id)
        found.release_stop = await release_stop(session, org, vehicle)
    return found


async def create(
    session: AsyncSession, org: OrgContext, body: s.VehicleCreate
) -> s.VehiclePublic:
    vehicle = Vehicle(organisation_id=org.organisation_id, **body.model_dump())
    await service.register(session, org, vehicle)
    return await detail(session, org, vehicle.id)


def event(
    vehicle: Vehicle, actor: UUID, action: str, reason: str | None = None
) -> VehicleEvent:
    return VehicleEvent(
        organisation_id=vehicle.organisation_id,
        vehicle_id=vehicle.id,
        action=action,
        reason=reason,
        recorded_at=utc_now(),
        recorded_by=actor,
    )


async def update(
    session: AsyncSession, org: OrgContext, vehicle_id: UUID, body: s.VehicleChange
) -> s.VehiclePublic:
    vehicle = await editable(session, org, vehicle_id)
    wanted = body.model_dump(exclude_unset=True, exclude={"seen"})
    now = {field: getattr(vehicle, field) for field in wanted}
    shown = body.seen.model_dump() if body.seen is not None else now
    service.refuse_overtaken(seen.overtaken(now, shown, wanted), "vehicle")
    for field, value in seen.changes(now, shown, wanted).items():
        setattr(vehicle, field, value)
        if field in notifications.DATES:
            change = event(vehicle, org.user.id, "dates_changed")
            change.date_field = field
            change.old_date, change.new_date = now[field], value
            setattr(vehicle, notifications.DATES[field] + "_stage", 0)
        else:
            change = event(vehicle, org.user.id, "changed")
            change.text_field = field
            change.old_text, change.new_text = now[field], value
        session.add(change)
    await session.flush()
    return await detail(session, org, vehicle_id)


async def editable(session: AsyncSession, org: OrgContext, vehicle_id: UUID) -> Vehicle:
    vehicle = await service.get(
        session, Vehicle, org.organisation_id, vehicle_id, lock=True
    )
    if vehicle.status == "retired":
        raise Conflict(
            "This vehicle is retired and stays as it is. Choose another vehicle."
        )
    return vehicle


def block(
    vehicle: Vehicle, actor: UUID, reason: str, event_id: UUID | None = None
) -> VehicleEvent:
    transitions.move_vehicle(vehicle, "blocked")
    entry = event(vehicle, actor, "blocked", reason)
    entry.id = event_id or uuid4()
    vehicle.block_id = entry.id
    vehicle.blocked_at = entry.recorded_at
    vehicle.blocked_reason = reason
    return entry


RELEASE_STOPS: dict[s.ReleaseStop, str] = {
    "open_fault": "A safety fault is still open. Record its repair, then release the vehicle.",
    "unfinished_order": "The work order of a repaired fault is not finished yet. Complete or cancel it in Work orders, then release the vehicle.",
    "own_repair": "You repaired this vehicle, or have the work order of its repair. Somebody else has to release it.",
}


async def _unsettled(
    session: AsyncSession,
    org: OrgContext,
    vehicle: Vehicle,
    *,
    running: bool,
    lock: bool = False,
) -> list[tuple[UUID | None, str | None]]:
    """Who has the order of a repaired fault that is not finished, and its number.

    While Work orders is on (``running``) every such order counts, also one from before
    the last release: work on it can go on. While it is off, only those of this release."""
    defects = select(
        Defect.id,
        Defect.work_order_status,
        Defect.work_order_assigned_to,
        Defect.work_order_number,
    ).where(
        Defect.organisation_id == org.organisation_id,
        Defect.vehicle_id == vehicle.id,
        Defect.repaired_at.is_not(None),
    )
    if running:
        defects = defects.where(Defect.work_order_status.not_in(work_orders.SETTLED))
    else:
        defects = defects.where(
            or_(Defect.request_id.is_not(None), Defect.work_order_id.is_not(None))
        )
        if vehicle.released_at is not None:
            defects = defects.where(Defect.repaired_at > vehicle.released_at)
    orders = []
    rows = await session.execute(defects.order_by(Defect.id))
    for defect_id, status, who, number in rows:
        if not running:
            current = await product_hooks.current_order_assignment(
                session, org.organisation_id, messages.SOURCE, str(defect_id), lock=lock
            )
            if current is not None:
                status, who, number = current
        if status not in work_orders.SETTLED:
            orders.append((who, number))
    return orders


async def _left_open(
    session: AsyncSession, org: OrgContext, vehicle: Vehicle
) -> str | None:
    """What a release says when it did not wait for the news of a work order."""
    if await work_orders.switched_on(session, org.organisation_id):
        return None
    orders = await _unsettled(session, org, vehicle, running=False)
    if not orders:
        return None
    numbers = ", ".join(sorted(number for _, number in orders if number))
    return (
        "Work orders is switched off, so this release did not wait for a work order"
        f" that was not finished{f': {numbers}' if numbers else ''}."
    )


async def release_stop(
    session: AsyncSession,
    org: OrgContext,
    vehicle: Vehicle,
    *,
    lock_orders: bool = False,
) -> s.ReleaseStop | None:
    """What stops this person from releasing it, for the page and for the release."""
    actor = org.user.id
    defects = select(Defect.id).where(
        Defect.organisation_id == org.organisation_id,
        Defect.vehicle_id == vehicle.id,
    )
    if await session.scalar(
        defects.where(Defect.safety.is_(True), Defect.status == "open").limit(1)
    ):
        return "open_fault"
    # A work order can name the repairer before the workshop
    # records the repair here, or arrive later as a separate update.
    # Everybody it named counts, also before the work was sent back.
    since = vehicle.released_at
    # While work on a repaired fault goes on elsewhere, or the news of it is
    # still on its way, nobody knows yet who has to stay away from release.
    running = await work_orders.switched_on(session, org.organisation_id)
    if orders := await _unsettled(
        session, org, vehicle, running=running, lock=lock_orders
    ):
        if running:
            return "unfinished_order"
        # No news can come, so nothing waits for it. Whoever has the order counts as
        # the one who repaired, as for a finding of an inspection.
        if actor in {who for who, _ in orders}:
            return "own_repair"
    if running:
        stop = await work_orders.release_stop(session, vehicle, actor, lock=lock_orders)
        if stop:
            return stop
    elif await work_orders.completed_by(session, vehicle, actor, lock=lock_orders):
        return "own_repair"
    named = Defect.work_order_repairs.contains([{"by": str(actor)}])
    repaired = Defect.repaired_by == actor
    if since is not None:
        repaired = and_(Defect.repaired_at > since, repaired)
    repairs = await session.scalars(
        defects.with_only_columns(Defect.work_order_repairs).where(named)
    )
    if await session.scalar(defects.where(repaired)) or any(
        repair["by"] == str(actor)
        and (since is None or datetime.fromisoformat(repair["at"]) > since)
        for repairs_of_one in repairs
        for repair in repairs_of_one
    ):
        return "own_repair"
    return None


async def move(
    session: AsyncSession,
    org: OrgContext,
    vehicle_id: UUID,
    action: str,
    body: s.Phone | s.Reason,
) -> VehicleEvent:
    receipt = None
    if isinstance(body, s.Phone):
        receipt, new = await service.claim(session, org, action, vehicle_id, body)
        if not new:
            return await service.get(
                session, VehicleEvent, org.organisation_id, receipt.result_id
            )
    vehicle = await editable(session, org, vehicle_id)
    actor = org.user.id
    if isinstance(body, s.PhoneReason):
        assert receipt is not None
        entry = block(vehicle, actor, body.reason, receipt.result_id)
    else:
        reason = body.reason if isinstance(body, s.Reason) else None
        if isinstance(body, s.Release):
            if body.block_id != vehicle.block_id:
                raise Conflict(
                    "This vehicle was blocked again meanwhile. Open it and read the new reason."
                )
            stop = await release_stop(session, org, vehicle, lock_orders=True)
            if stop:
                raise Conflict(RELEASE_STOPS[stop])
            reason = await _left_open(session, org, vehicle)
        transitions.move_vehicle(vehicle, action)
        entry = event(vehicle, actor, action, reason)
        vehicle.block_id = None
        if action == "released":
            vehicle.blocked_at = vehicle.blocked_reason = None
            vehicle.released_at = entry.recorded_at
    if receipt and isinstance(body, s.Phone):
        entry.id = receipt.result_id
        entry.request_hash = receipt.request_hash
        entry.client_key = body.client_key
        entry.client_time = body.client_time
    if action == "released":
        vehicle.release_id = entry.id
    session.add(entry)
    await session.flush()
    return entry


async def history(
    session: AsyncSession, org: OrgContext, vehicle_id: UUID, paging: PaginationParams
) -> PaginatedResponse[s.VehicleEventPublic]:
    await service.get(session, Vehicle, org.organisation_id, vehicle_id)
    return await service.page(
        session,
        select(VehicleEvent)
        .where(
            VehicleEvent.organisation_id == org.organisation_id,
            VehicleEvent.vehicle_id == vehicle_id,
        )
        .order_by(VehicleEvent.recorded_at.desc(), VehicleEvent.id),
        paging,
        s.VehicleEventPublic,
    )
