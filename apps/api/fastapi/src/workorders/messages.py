"""The outbox contract with the modules that open work orders (ADR-0067).

They send the outbox message ``workorders.open``, read here only, and hear the
integration event ``workorders.order_changed`` (ADR-0078, ADR-0079): once when the order
opens, at every later status and whenever somebody else gets the work. ``version`` only rises, so a reader ignores a
message whose version is not higher than the one it has. ``refused`` means no order
was made; the order fields and the version are then null and ``reason`` says why.

``request_id`` is made by the asking side, new for every request, and comes back in
every message about it. The asking side ignores a message with another one and starts
counting versions again for a new request. A sender without it gets one order per
source, ever. ``request_number`` rises with every request for a source: a request that
arrives after a newer one is kept and changes nothing.
"""

import uuid

from pydantic import Field
from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events
from src.models import BaseModel, UtcDateTime

from .register import ORDER_CHANGED, PUBLISHER

OPEN_TOPIC = "workorders.open"
REFUSED = "refused"
#: The organisation does not have work orders switched on.
PRODUCT_OFF = "product_off"


class WorkOrderCompletion(BaseModel):
    by: uuid.UUID
    at: UtcDateTime
    #: When the server heard of it. ``at`` can come from the clock of a phone.
    recorded_at: UtcDateTime | None = None


class WorkOrderChanged(BaseModel):
    organisation_id: str
    source_kind: str
    source_id: str
    request_id: str | None
    order_id: str | None
    order_number: str | None
    status: str
    version: int | None
    #: Why it was cancelled, or a code when refused.
    reason: str | None = None
    #: Account id of the person who completed the work, and nothing else of them.
    repaired_by: uuid.UUID | None = None
    #: Who has the work: the account id of one member, or a team, or neither.
    assigned_to: uuid.UUID | None = None
    team: str | None = None
    #: When that person completed it. The message itself can arrive much later.
    repaired_at: UtcDateTime | None = None
    #: Everybody who ever completed this order, also before it was sent back. Every
    #: message carries all of them, so a reader never depends on an earlier one.
    completions: list[WorkOrderCompletion] = Field(default_factory=list)


async def publish(session: AsyncSession, change: WorkOrderChanged, *, key: str) -> None:
    """Tell every module that listens, in the caller's transaction. ``key`` names this
    one occurrence: the same key again adds nothing."""
    await integration_events.publish(
        session,
        publisher=PUBLISHER,
        event=ORDER_CHANGED,
        data=change,
        key=key,
        organisation_id=change.organisation_id,
    )
