"""The outbox contract with the modules that open work orders (ADR-0067).

They send ``workorders.open`` and hear ``workorders.changed``: once when the order
opens and at every later status. ``version`` only rises, so a reader ignores a
message whose version is not higher than the one it has. ``refused`` means no order
was made; the order fields and the version are then null and ``reason`` says why.

``request_id`` is made by the asking side, new for every request, and comes back in
every message about it. The asking side ignores a message with another one and starts
counting versions again for a new request. A sender without it gets one order per
source, ever.
"""

import uuid

from src.models import BaseModel

OPEN_TOPIC = "workorders.open"
CHANGED_TOPIC = "workorders.changed"
REFUSED = "refused"
#: The organisation does not have work orders switched on.
PRODUCT_OFF = "product_off"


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
