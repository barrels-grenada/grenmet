"""Open once per source, in the same transaction as outbox delivery."""

import logging
import uuid
from datetime import date

from pydantic import ConfigDict, Field, ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.organisations import service as organisations

from . import messages, photos, service
from .dates import end_of_day
from .models import WorkOrder, WorkOrderPriority, WorkOrderRequest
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
    request_id: Reference | None = None
    #: Higher for every new request of one source. Without it the order of arrival counts.
    request_number: int | None = Field(default=None, ge=1, le=2_147_483_647)
    #: The changes of the source this request knows of; its later news counts on.
    change_number: int | None = Field(default=None, ge=0, le=2_147_483_647)
    title: Label
    description: str = Field(max_length=10000)
    place: str | None = Field(default=None, max_length=200)
    priority: WorkOrderPriority
    #: Finished photos of the module that asks; the order gets its own copies.
    photo_ids: list[uuid.UUID] = Field(default_factory=list, max_length=50)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    #: A Grenada day; the order is due at its end.
    solve_before: date | None = Field(default=None, lt=date(2200, 1, 1))
    #: Why the last repair did not solve it, when the source was checked.
    reason: str | None = Field(default=None, max_length=2000)


@outbox.handler(messages.OPEN_TOPIC)
async def open_order(session: AsyncSession, message: outbox.OutboxMessage) -> None:
    try:
        body = WorkOrderOpenPayload.model_validate(message.payload)
    except ValidationError as exc:
        raise outbox.TerminalFailure("Invalid workorders.open payload") from exc
    org = body.organisation_id
    if org != message.organisation_id:
        raise outbox.TerminalFailure("Mismatched work order organisation")
    # Two separate deliveries may race even with different outbox dedupe keys.
    await service.lock_source(session, org, body.source_kind, body.source_id)
    if await _answered(session, body):
        return
    if await _overtaken(session, body):
        # The source listens to its newest request only: to answer the older one would
        # take the order away from the newer.
        _remember(session, body, None)
        return
    if body.request_id is not None:
        unfinished = await service.unfinished_for(
            session, org, body.source_kind, body.source_id
        )
        if unfinished is not None:
            _remember(session, body, unfinished)
            await service.answer_again(
                session, unfinished, body.request_id, reason=body.reason
            )
            return
    if not await organisations.is_app_enabled(
        session, organisation_id=org, app_key="workorders"
    ):
        _remember(session, body, None)
        await _refuse(session, body, message.id)
        return
    order = await service.open_order(
        session,
        org,
        source_kind=body.source_kind,
        source_id=body.source_id,
        request_id=body.request_id,
        title=body.title,
        description=body.description,
        place=body.place or PLACE_NOT_GIVEN,
        priority=body.priority.value,
        due_at=end_of_day(body.solve_before) if body.solve_before else None,
        latitude=body.latitude,
        longitude=body.longitude,
    )
    order.source_change = body.change_number
    order.source_priority = body.priority.value
    order.source_solve_before = body.solve_before
    await photos.request_copies(session, order, body.photo_ids)
    _remember(session, body, order)


async def _answered(session: AsyncSession, body: WorkOrderOpenPayload) -> bool:
    """Whether this request was dealt with before. Without a request id: whether the
    source ever had an order."""
    if body.request_id is None:
        query = select(WorkOrder.id).where(
            WorkOrder.organisation_id == body.organisation_id,
            WorkOrder.source_kind == body.source_kind,
            WorkOrder.source_id == body.source_id,
        )
    else:
        query = select(WorkOrderRequest.id).where(
            WorkOrderRequest.organisation_id == body.organisation_id,
            WorkOrderRequest.source_kind == body.source_kind,
            WorkOrderRequest.source_id == body.source_id,
            WorkOrderRequest.request_id == body.request_id,
        )
    return await session.scalar(query.limit(1)) is not None


async def _overtaken(session: AsyncSession, body: WorkOrderOpenPayload) -> bool:
    """Whether a newer request of this source was dealt with before this one."""
    if body.request_id is None or body.request_number is None:
        return False
    newest = await session.scalar(
        select(func.max(WorkOrderRequest.request_number)).where(
            WorkOrderRequest.organisation_id == body.organisation_id,
            WorkOrderRequest.source_kind == body.source_kind,
            WorkOrderRequest.source_id == body.source_id,
        )
    )
    return newest is not None and newest > body.request_number


def _remember(
    session: AsyncSession, body: WorkOrderOpenPayload, order: WorkOrder | None
) -> None:
    if body.request_id is None:
        return
    session.add(
        WorkOrderRequest(
            organisation_id=body.organisation_id,
            source_kind=body.source_kind,
            source_id=body.source_id,
            request_id=body.request_id,
            request_number=body.request_number,
            order_id=order.id if order else None,
        )
    )


async def _refuse(
    session: AsyncSession, body: WorkOrderOpenPayload, message_id: uuid.UUID
) -> None:
    logger.info(
        "Refused a work order: product switched off",
        extra={"organisation_id": body.organisation_id},
    )
    # A request id is only unique for the module that made it, so the source goes along.
    asked = f"{body.organisation_id}:{body.source_kind}:{body.source_id}"
    await messages.publish(
        session,
        messages.WorkOrderChanged(
            organisation_id=body.organisation_id,
            source_kind=body.source_kind,
            source_id=body.source_id,
            request_id=body.request_id,
            order_id=None,
            order_number=None,
            status=messages.REFUSED,
            version=None,
            reason=messages.PRODUCT_OFF,
        ),
        key=f"{asked}:{body.request_id or message_id}:refused",
    )
