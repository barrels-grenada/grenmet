"""A reply describes an order. Only a repair changes the defect."""

from uuid import uuid4

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.integration_events import IntegrationEvent
from src.organisations import entitlements, service

from . import check_lists, messages, transitions
from .models import Defect, Vehicle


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
    if row.status != "open" or row.work_order_status not in ("not_asked", "refused"):
        raise transitions.Conflict("This defect is repaired or already has a request")
    if not entitlements.is_known("workorders") or not await service.is_app_enabled(
        session, organisation_id=row.organisation_id, app_key="workorders"
    ):
        if automatic:
            return
        raise transitions.Conflict("Work orders are unavailable for this organisation.")
    row.request_id = uuid4()
    row.work_order_id = None
    row.work_order_number = None
    row.work_order_version = None
    row.work_order_reason = None
    transitions.order_state(row, "requested")
    message = messages.WorkOrderOpen(
        organisation_id=row.organisation_id,
        source_id=row.id,
        request_id=row.request_id,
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


async def receive(session: AsyncSession, event: IntegrationEvent) -> None:
    data = event.data.model_dump(mode="json")
    if (
        not event.organisation_id
        or event.name != "workorders.order_changed"
        or data.get("source_kind") != messages.SOURCE
    ):
        return
    try:
        reply = messages.OrderChanged.model_validate(data)
    except ValidationError:
        raise outbox.TerminalFailure("Invalid work order reply") from None
    row = await session.scalar(
        select(Defect)
        .where(
            Defect.organisation_id == event.organisation_id,
            Defect.id == reply.source_id,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if (
        row is None
        or row.request_id != reply.request_id
        or (
            row.work_order_version is not None
            and row.work_order_version >= reply.version
        )
    ):
        return
    row.work_order_id = reply.order_id
    row.work_order_number = (
        str(reply.order_number) if reply.order_number is not None else None
    )
    row.work_order_version = reply.version
    row.work_order_reason = reply.reason
    transitions.order_state(row, reply.status)
    await session.flush()
