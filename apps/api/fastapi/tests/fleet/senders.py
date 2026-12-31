"""Publisher payloads kept independent of the fleet readers."""

import uuid

from src.models import BaseModel


# d15baf5ba, src/tenancies/events.py
class KeyEvent(BaseModel):
    item_id: uuid.UUID
    key_number: str
    tenancy_id: uuid.UUID


# Provisional workorders.order_changed from the supplied field list.
# The sender commit is pending.
class OrderChanged(BaseModel):
    organisation_id: str
    source_kind: str
    source_id: uuid.UUID
    request_id: uuid.UUID
    order_id: str | None
    order_number: str | None
    status: str
    version: int | None
    reason: str | None
    repaired_by: uuid.UUID | None
