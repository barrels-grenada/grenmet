"""Publisher payloads kept independent of the fleet readers."""

import uuid

from src.models import BaseModel


# d15baf5ba, src/tenancies/events.py
class KeyEvent(BaseModel):
    item_id: uuid.UUID
    key_number: str
    tenancy_id: uuid.UUID
