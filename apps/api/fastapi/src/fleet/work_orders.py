"""A reply describes an order. Only a repair changes the defect."""

from datetime import datetime
from uuid import UUID, uuid4

from pydantic import ValidationError
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.integration_events import IntegrationEvent
from src.organisations import entitlements, product_hooks, service

from . import check_lists, messages, schemas, transitions
from .models import Defect, Vehicle

REQUESTABLE = ("not_asked", "refused", "cancelled")
#: No work goes on, and nobody can complete it any more without a new message.
SETTLED = (*REQUESTABLE, "done", "closed")


def _title(vehicle: Vehicle, point: str | None) -> str:
    label = check_lists.LABELS.get(point or "", "Defect")
    number = vehicle.number
    if not number.casefold().startswith("vehicle "):
        number = f"Vehicle {number}"
    return f"{number}: {label}"


async def switched_on(session: AsyncSession, organisation_id: str) -> bool:
    """While work orders is off, no request goes out and no news comes in."""
    return entitlements.is_known("workorders") and await service.is_app_enabled(
        session, organisation_id=organisation_id, app_key="workorders"
    )


async def completed_by(
    session: AsyncSession, vehicle: Vehicle, actor: UUID, *, lock: bool
) -> bool:
    """Did this person complete an order since the last release? Also while off."""
    sent = await session.scalars(
        select(Defect.id)
        .where(
            Defect.organisation_id == vehicle.organisation_id,
            Defect.vehicle_id == vehicle.id,
            or_(Defect.request_id.is_not(None), Defect.work_order_id.is_not(None)),
        )
        .order_by(Defect.id)
    )
    for defect_id in sent.all():
        if await product_hooks.completed_order_since(
            session,
            vehicle.organisation_id,
            messages.SOURCE,
            str(defect_id),
            actor,
            vehicle.released_at,
            lock=lock,
        ):
            return True
    return False


async def release_stop(
    session: AsyncSession, vehicle: Vehicle, actor: UUID, *, lock: bool
) -> schemas.ReleaseStop | None:
    linked = await session.execute(
        select(
            Defect.id,
            Defect.work_order_id,
            Defect.work_order_version,
            Defect.repaired_at,
        )
        .where(
            Defect.organisation_id == vehicle.organisation_id,
            Defect.vehicle_id == vehicle.id,
            or_(Defect.request_id.is_not(None), Defect.work_order_id.is_not(None)),
        )
        .order_by(Defect.id)
    )
    for defect_id, order_id, version, repaired_at in linked:
        if repaired_at is None:
            # An open minor fault does not hold release for anyone else.
            completed = await product_hooks.completed_order_since(
                session,
                vehicle.organisation_id,
                messages.SOURCE,
                str(defect_id),
                actor,
                vehicle.released_at,
                lock=lock,
            )
            if completed is None:
                return "unfinished_order"
            if completed:
                return "own_repair"
        elif not await product_hooks.order_is_settled(
            session,
            vehicle.organisation_id,
            messages.SOURCE,
            str(defect_id),
            order_id,
            version,
            lock=lock,
        ):
            return "unfinished_order"
    return None


async def ask(
    session: AsyncSession,
    row: Defect,
    vehicle: Vehicle,
    *,
    automatic: bool = False,
    remark: str | None = None,
) -> None:
    if row.status != "open":
        raise transitions.Conflict(
            "This fault is already repaired. It needs no work order."
        )
    if row.work_order_status not in REQUESTABLE:
        raise transitions.Conflict(
            "A work order was already asked for. Follow it in Work orders."
        )
    if not await switched_on(session, row.organisation_id):
        if automatic:
            return
        raise transitions.Conflict(
            "Work orders are switched off here. Record the repair, or ask the owner to switch them on."
        )
    row.request_id = uuid4()
    row.work_order_requests += 1
    row.work_order_id = None
    row.work_order_number = None
    row.work_order_version = None
    row.work_order_reason = None
    row.work_order_repaired_by = None
    row.work_order_repaired_at = None
    row.work_order_assigned_to = None
    transitions.order_state(row, "requested")
    message = messages.WorkOrderOpen(
        organisation_id=row.organisation_id,
        source_id=row.id,
        request_id=row.request_id,
        request_number=row.work_order_requests,
        title=_title(vehicle, row.point),
        description=remark if remark is not None else row.note,
        place=vehicle.home_place,
        priority="urgent" if row.safety else "normal",
    )
    await outbox.enqueue(
        session,
        topic=messages.TOPIC,
        payload=message.model_dump(mode="json"),
        dedupe_key=str(row.request_id),
        organisation_id=row.organisation_id,
    )
    await session.flush()


def _remember_repairers(
    row: Defect, reply: messages.OrderChanged, said_at: datetime
) -> None:
    """Add who completed the order, and when: the later of the time that was given and
    the time the server heard it. The same news again adds nothing. News from a version
    that sends no list names one person at most; ``said_at`` is when that was said."""
    known = list(row.work_order_repairs)
    done_by = [
        (done.by, schemas.naive(max(done.at, done.recorded_at or done.at)))
        for done in reply.completions
    ]
    if not done_by and reply.repaired_by:
        at = schemas.naive(said_at)
        if reply.repaired_at:
            at = max(at, schemas.naive(reply.repaired_at))
        done_by = [(reply.repaired_by, at)]
    for by, at in done_by:
        entry = {"by": str(by), "at": at.isoformat()}
        if entry not in known:
            known.append(entry)
    if known != row.work_order_repairs:
        row.work_order_repairs = known


async def receive(session: AsyncSession, event: IntegrationEvent) -> None:
    data = event.data.model_dump(mode="json")
    if (
        not event.organisation_id
        or event.name != "workorders.order_changed"
        or data.get("source_kind") != messages.SOURCE
        or data.get("organisation_id") != event.organisation_id
    ):
        return
    try:
        reply = messages.OrderChanged.model_validate(data)
    except ValidationError:
        raise outbox.TerminalFailure("Invalid work order reply") from None
    # Match the vehicle-first lock order used by repair and release.
    vehicle = await session.scalar(
        select(Vehicle.id)
        .join(
            Defect,
            (Defect.vehicle_id == Vehicle.id)
            & (Defect.organisation_id == Vehicle.organisation_id),
        )
        .where(
            Vehicle.organisation_id == event.organisation_id,
            Defect.id == reply.source_id,
        )
        .with_for_update(of=Vehicle)
    )
    if vehicle is None:
        return
    row = await session.scalar(
        select(Defect)
        .where(
            Defect.organisation_id == event.organisation_id,
            Defect.id == reply.source_id,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None:
        return
    # Also late news of an earlier step or request names who did that repair: that
    # person does not release the vehicle. It moves nothing else.
    _remember_repairers(row, reply, event.occurred_at)
    if row.request_id != reply.request_id or (
        reply.version is not None
        and row.work_order_version is not None
        and row.work_order_version >= reply.version
    ):
        await session.flush()
        return
    if reply.version is None:
        # Refusals have no order or sequence. They answer only a pending request.
        if reply.status != "refused" or row.work_order_status != "requested":
            return
    elif row.work_order_status == "refused":
        return
    # An order sent back to work names nobody until it is done again; the list keeps
    # everybody who was named before.
    row.work_order_repaired_by = reply.repaired_by
    row.work_order_repaired_at = (
        schemas.naive(reply.repaired_at) if reply.repaired_at else None
    )
    row.work_order_assigned_to = None if reply.status in SETTLED else reply.assigned_to
    row.work_order_id = reply.order_id
    row.work_order_number = (
        str(reply.order_number) if reply.order_number is not None else None
    )
    row.work_order_version = reply.version
    row.work_order_reason = reply.reason
    transitions.order_state(row, reply.status)
    await session.flush()
