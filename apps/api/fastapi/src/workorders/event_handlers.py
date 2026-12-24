"""Events of other modules that change a work order (ADR-0078, ADR-0079)."""

import uuid

from pydantic import ConfigDict, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.audit import service as audit_service
from src.integration_events import IntegrationEvent
from src.models import BaseModel

from . import history, service
from .models import WorkOrderStatus, WorkOrderStep

FINDING_KIND = "inspections.finding"


class FindingSolved(BaseModel):
    """What this module reads of ``inspections.finding_solved``."""

    model_config = ConfigDict(extra="ignore")

    organisation_id: str
    finding_id: str
    order_id: str | None = None
    order_version: int | None = None
    solved_by: uuid.UUID


async def finding_solved(session: AsyncSession, event: IntegrationEvent) -> None:
    """Close the done order of a solved finding in the name of who checked it.

    An order that is not done, that this person completed, or that changed since the
    version they knew only notes it."""
    try:
        body = FindingSolved.model_validate(event.data.model_dump())
    except ValidationError as exc:
        raise outbox.TerminalFailure(
            f"finding_solved does not fit ({type(exc).__name__})"
        ) from None
    org = body.organisation_id
    if org != event.organisation_id:
        raise outbox.TerminalFailure("Mismatched organisation of a solved finding")
    order = await service.unfinished_for(session, org, FINDING_KIND, body.finding_id)
    if order is None:
        return
    audit_service.set_actor(session, body.solved_by)
    history.record(session, order, WorkOrderStep.FINDING_SOLVED, body.solved_by)
    await session.flush()
    if (
        order.status == WorkOrderStatus.DONE.value
        and (order.id, order.version) == (body.order_id, body.order_version)
        and order.completed_by != body.solved_by
    ):
        await service.change_status(
            session,
            org,
            order.id,
            order.version,
            WorkOrderStatus.CLOSED,
            actor_id=body.solved_by,
        )
