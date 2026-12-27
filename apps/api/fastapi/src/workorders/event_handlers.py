"""Events of other modules that change a work order (ADR-0078, ADR-0079)."""

import uuid
from datetime import date

from pydantic import ConfigDict, Field, ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.audit import service as audit_service
from src.integration_events import IntegrationEvent
from src.models import BaseModel
from src.notifications import service as notification_service
from src.organisations import grants
from src.organisations import service as organisations

from . import history, notifications, photos, service
from .dates import end_of_day
from .models import (
    WorkOrder,
    WorkOrderEvent,
    WorkOrderPriority,
    WorkOrderStatus,
    WorkOrderStep,
)

FINDING_KIND = "inspections.finding"
CANCEL_KEY = "workorders.orders.cancel"
_BACK_TO_WORK = (WorkOrderStep.SENT_BACK.value, WorkOrderStep.REOPENED.value)


class FindingSolved(BaseModel):
    """What this module reads of ``inspections.finding_solved``."""

    model_config = ConfigDict(extra="ignore")

    organisation_id: str
    finding_id: str
    order_id: str | None = None
    order_version: int | None = None
    solved_by: uuid.UUID


class FindingChanged(BaseModel):
    """What this module reads of ``inspections.finding_changed``: how it stands now."""

    model_config = ConfigDict(extra="ignore")

    organisation_id: str
    finding_id: str
    number: int = Field(ge=0, le=2_147_483_647)
    priority: WorkOrderPriority
    solve_before: date = Field(lt=date(2200, 1, 1))
    photo_ids: list[uuid.UUID] = Field(max_length=50)
    changed_by: uuid.UUID | None = None


class FindingAccepted(BaseModel):
    """What this module reads of ``inspections.finding_accepted``."""

    model_config = ConfigDict(extra="ignore")

    organisation_id: str
    finding_id: str
    accepted_by: uuid.UUID


def _read[T: (FindingSolved, FindingChanged, FindingAccepted)](
    model: type[T], event: IntegrationEvent
) -> T:
    try:
        body = model.model_validate(event.data.model_dump())
    except ValidationError as exc:
        # ``from None``: a validation error quotes the payload (ADR-0037).
        raise outbox.TerminalFailure(
            f"{event.name} does not fit ({type(exc).__name__})"
        ) from None
    if body.organisation_id != event.organisation_id:
        raise outbox.TerminalFailure(f"{event.name}: mismatched organisation")
    return body


async def finding_solved(session: AsyncSession, event: IntegrationEvent) -> None:
    """Close the done order of a solved finding in the name of who checked it.

    An order that is not done, that this person completed, or that changed since the
    version they knew only notes it, once."""
    body = _read(FindingSolved, event)
    org = body.organisation_id
    order = await service.unfinished_for(session, org, FINDING_KIND, body.finding_id)
    if order is None:
        return
    audit_service.set_actor(session, body.solved_by)
    closes = (
        order.status == WorkOrderStatus.DONE.value
        and (order.id, order.version) == (body.order_id, body.order_version)
        and order.completed_by != body.solved_by
    )
    if closes or not await _noted(session, order, WorkOrderStep.FINDING_SOLVED):
        history.record(session, order, WorkOrderStep.FINDING_SOLVED, body.solved_by)
        await session.flush()
    if closes:
        await service.change_status(
            session,
            org,
            order.id,
            order.version,
            WorkOrderStatus.CLOSED,
            actor_id=body.solved_by,
        )


async def finding_changed(session: AsyncSession, event: IntegrationEvent) -> None:
    """Follow a new level, date or photo of the finding. What a person set on the order
    stays until the finding itself changes there. The order's news stays as it was."""
    body = _read(FindingChanged, event)
    org = body.organisation_id
    # An order that is being opened now is waited for.
    await service.lock_source(session, org, FINDING_KIND, body.finding_id)
    order = await service.unfinished_for(session, org, FINDING_KIND, body.finding_id)
    if order is None or (
        order.source_change is not None and body.number <= order.source_change
    ):
        return
    audit_service.set_actor(session, body.changed_by)
    changed = _follow(order, body)
    if await photos.request_copies(session, order, body.photo_ids):
        changed = True
    if changed:
        history.record(session, order, WorkOrderStep.FINDING_CHANGED, body.changed_by)
        # The check of done work names its version; nobody edits against it any more.
        if order.status != WorkOrderStatus.DONE.value:
            order.version += 1
    await session.flush()


def _follow(order: WorkOrder, body: FindingChanged) -> bool:
    before = (order.priority, order.due_at)
    # An order from before these columns does not say what its finding said last, so
    # what differs may be a person's own choice: it stays, and the history says that the
    # finding changed.
    first = order.source_priority is None
    if not first:
        if body.priority.value != order.source_priority:
            order.priority = body.priority.value
        if body.solve_before != order.source_solve_before:
            order.due_at = end_of_day(body.solve_before)
    order.source_change = body.number
    order.source_priority = body.priority.value
    order.source_solve_before = body.solve_before
    return first or (order.priority, order.due_at) != before


async def finding_accepted(session: AsyncSession, event: IntegrationEvent) -> None:
    """Note it on the order and tell whoever has it. If the work goes on is theirs to
    decide: the order keeps its status."""
    body = _read(FindingAccepted, event)
    org = body.organisation_id
    # An order that is being opened now is waited for.
    await service.lock_source(session, org, FINDING_KIND, body.finding_id)
    order = await service.unfinished_for(session, org, FINDING_KIND, body.finding_id)
    if order is None or await _noted(session, order, WorkOrderStep.FINDING_ACCEPTED):
        return
    audit_service.set_actor(session, body.accepted_by)
    history.record(session, order, WorkOrderStep.FINDING_ACCEPTED, body.accepted_by)
    await session.flush()
    if order.status == WorkOrderStatus.DONE.value:
        return
    # Somebody who left the organisation keeps the order until it is given on.
    if order.assigned_to is not None and await organisations.find_membership(
        session, organisation_id=org, user_id=order.assigned_to
    ):
        told = [order.assigned_to]
    else:
        told = list(
            await grants.holders(
                session, organisation_id=org, permission_keys=[CANCEL_KEY]
            )
        )
    await notification_service.notify(
        session,
        event_key=notifications.FINDING_ACCEPTED,
        organisation_id=org,
        recipients=told,
        context={"number": order.number, "title": order.title},
        entity_type="work_order",
        entity_id=order.id,
        exclude=[body.accepted_by],
    )


async def _noted(session: AsyncSession, order: WorkOrder, step: WorkOrderStep) -> bool:
    """Whether the order has this step since it last went back to work. After that it
    is news again: whoever has the work now was not told."""
    last = await session.scalar(
        select(WorkOrderEvent.what)
        .where(
            WorkOrderEvent.organisation_id == order.organisation_id,
            WorkOrderEvent.order_id == order.id,
            WorkOrderEvent.what.in_([step.value, *_BACK_TO_WORK]),
        )
        .order_by(WorkOrderEvent.created_at.desc(), WorkOrderEvent.id.desc())
        .limit(1)
    )
    return last == step.value
