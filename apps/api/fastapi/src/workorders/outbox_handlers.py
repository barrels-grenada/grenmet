"""Open once per source, in the same transaction as outbox delivery."""

import logging

from pydantic import ConfigDict, Field, ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.organisations import service as organisations

from . import service
from .models import WorkOrder, WorkOrderPriority
from .schemas import Label, Reference, WorkOrderInput

logger = logging.getLogger(__name__)


#: An order always shows a place; a finding does not always have one.
PLACE_NOT_GIVEN = "Not given"


class WorkOrderOpenPayload(WorkOrderInput):
    # A sender may be deployed first: a field this module does not know is ignored.
    model_config = ConfigDict(extra="ignore")

    organisation_id: Reference
    source_kind: str = Field(min_length=1, max_length=60)
    source_id: Reference
    title: Label
    description: str = Field(max_length=10000)
    place: str | None = Field(default=None, max_length=200)
    priority: WorkOrderPriority


@outbox.handler("workorders.open")
async def open_order(session: AsyncSession, message: outbox.OutboxMessage) -> None:
    try:
        body = WorkOrderOpenPayload.model_validate(message.payload)
    except ValidationError as exc:
        raise outbox.TerminalFailure("Invalid workorders.open payload") from exc
    org = body.organisation_id
    if org != message.organisation_id:
        raise outbox.TerminalFailure("Mismatched work order organisation")
    if not await organisations.is_app_enabled(
        session, organisation_id=org, app_key="workorders"
    ):
        logger.info(
            "Dropped work order for disabled product", extra={"organisation_id": org}
        )
        return

    # Two separate deliveries may race even with different outbox dedupe keys.
    key = f"workorders:{org}:{body.source_kind}:{body.source_id}"
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtextextended(key, 0)))
    )
    existing = await session.scalar(
        select(WorkOrder.id).where(
            WorkOrder.organisation_id == org,
            WorkOrder.source_kind == body.source_kind,
            WorkOrder.source_id == body.source_id,
        )
    )
    if existing is None:
        await service.open_order(
            session,
            org,
            source_kind=body.source_kind,
            source_id=body.source_id,
            title=body.title,
            description=body.description,
            place=body.place or PLACE_NOT_GIVEN,
            priority=body.priority.value,
        )
