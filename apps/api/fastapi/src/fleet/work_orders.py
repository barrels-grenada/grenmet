"""A reply describes an order. Only a repair changes the defect."""

from datetime import datetime
from uuid import UUID, uuid4

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.integration_events import IntegrationEvent
from src.organisations import entitlements, service

from . import check_lists, messages, schemas, transitions
from .models import Defect, Vehicle

REQUESTABLE = ("not_asked", "refused", "cancelled")
#: Only the completion itself says when a repair was done. "closed" names the same
#: person later, which must not look like a second repair.
REPORTED_DONE = "done"


def _title(vehicle: Vehicle, point: str | None) -> str:
    label = next(
        (
            item.label
            for version in reversed(check_lists.LISTS[vehicle.kind])
            for item in version.points
            if item.key == point
        ),
        "Defect",
    )
    number = vehicle.number
    if not number.casefold().startswith("vehicle "):
        number = f"Vehicle {number}"
    return f"{number}: {label}"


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
    if not entitlements.is_known("workorders") or not await service.is_app_enabled(
        session, organisation_id=row.organisation_id, app_key="workorders"
    ):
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


def _repaired(row: Defect, by: UUID, at: datetime) -> None:
    """Add who did a repair, and when. The same news again adds nothing."""
    entry = {"by": str(by), "at": at.isoformat()}
    if entry not in row.work_order_repairs:
        row.work_order_repairs = [*row.work_order_repairs, entry]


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
    at = schemas.naive(event.occurred_at)
    if row.request_id != reply.request_id or (
        reply.version is not None
        and row.work_order_version is not None
        and row.work_order_version >= reply.version
    ):
        # Late news of an earlier step or an earlier request moves nothing, but who
        # did that repair still counts: that person does not release the vehicle.
        if reply.repaired_by is not None and reply.status == REPORTED_DONE:
            _repaired(row, reply.repaired_by, at)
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
    if reply.repaired_by != row.work_order_repaired_by:
        row.work_order_repaired_by = reply.repaired_by
        row.work_order_repaired_at = None
        if reply.repaired_by is not None:
            row.work_order_repaired_at = at
            _repaired(row, reply.repaired_by, at)
    row.work_order_id = reply.order_id
    row.work_order_number = (
        str(reply.order_number) if reply.order_number is not None else None
    )
    row.work_order_version = reply.version
    row.work_order_reason = reply.reason
    transitions.order_state(row, reply.status)
    await session.flush()
