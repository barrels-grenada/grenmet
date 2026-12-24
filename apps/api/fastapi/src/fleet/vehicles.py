"""Compute driving advice at read time. Lock the vehicle before any change."""

from datetime import date, datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import Select, and_, case, func, or_, select
from sqlalchemy.dialects.postgresql import array
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import NotFoundError
from src.organisations.dependencies import OrgContext
from src.pagination import PaginatedResponse, PaginationParams
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from . import notifications, people, service, transitions, work_orders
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
    return rows.data[0]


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
    details_changed = False
    for field, value in body.model_dump(exclude_unset=True).items():
        old = getattr(vehicle, field)
        if old == value:
            continue
        setattr(vehicle, field, value)
        if field in notifications.DATES:
            change = event(vehicle, org.user.id, "dates_changed")
            change.date_field = field
            change.old_date = old
            change.new_date = value
            session.add(change)
            setattr(vehicle, notifications.DATES[field] + "_stage", 0)
        else:
            details_changed = True
    if details_changed:
        session.add(event(vehicle, org.user.id, "changed"))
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
        if isinstance(body, s.Release):
            if body.block_id != vehicle.block_id:
                raise Conflict(
                    "This vehicle was blocked again meanwhile. Open it and read the new reason."
                )
            defects = select(Defect.id).where(
                Defect.organisation_id == org.organisation_id,
                Defect.vehicle_id == vehicle_id,
            )
            if await session.scalar(
                defects.where(Defect.safety.is_(True), Defect.status == "open")
            ):
                raise Conflict(
                    "A safety fault is still open. Record its repair, then release the vehicle."
                )
            # A work order can name the repairer before the workshop
            # records the repair here, or arrive later as a separate update.
            # Everybody it named counts, also before the work was sent back.
            since = vehicle.released_at
            # While work on a repaired fault goes on elsewhere, or the news of it is
            # still on its way, nobody knows yet who has to stay away from release.
            unsettled = defects.where(
                Defect.repaired_at.is_not(None),
                Defect.work_order_status.not_in(work_orders.SETTLED),
            )
            if since is not None:
                unsettled = unsettled.where(Defect.repaired_at > since)
            if await session.scalar(unsettled.limit(1)):
                raise Conflict(
                    "The work order of a repaired fault is not finished yet. Complete or cancel it in Work orders, then release the vehicle."
                )
            named = Defect.work_order_repairs.contains([{"by": str(actor)}])
            repaired = or_(Defect.repaired_by == actor, named)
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
                raise Conflict(
                    "You repaired this vehicle. Somebody else has to release it."
                )
        transitions.move_vehicle(vehicle, action)
        entry = event(
            vehicle, actor, action, body.reason if isinstance(body, s.Reason) else None
        )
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
