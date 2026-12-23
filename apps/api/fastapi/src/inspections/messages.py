"""The outbox contract with work orders (ADR-0026, ADR-0067). No module imports.

``workorders.open`` is sent once per finding. ``workorders.changed`` comes back;
it updates what the finding shows and never closes it.
"""

from pydantic import Field

from src.models import BaseModel

WORK_ORDER_OPEN_TOPIC = "workorders.open"
WORK_ORDER_CHANGED_TOPIC = "workorders.changed"
FINDING_KIND = "inspections.finding"
#: Work order statuses that mean the job is reported done.
DONE_STATUSES = frozenset({"done", "closed"})
#: Finding severity to work order priority.
PRIORITIES = {"low": "low", "medium": "normal", "high": "high", "critical": "urgent"}


class WorkOrderOpen(BaseModel):
    organisation_id: str
    source_kind: str
    source_id: str
    title: str
    description: str
    place: str | None = None
    priority: str


class WorkOrderChanged(BaseModel):
    organisation_id: str | None = None
    source_kind: str = Field(max_length=60)
    source_id: str = Field(max_length=100)
    work_order_id: str = Field(min_length=1, max_length=100)
    number: str | int | None = None
    status: str = Field(min_length=1, max_length=20)
