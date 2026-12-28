"""The contract with work orders (ADR-0026, ADR-0067, ADR-0079). No module imports.

``workorders.open`` is an outbox topic, sent once per request. The news comes back
as the integration event ``workorders.order_changed``, at opening and at every
change of status. It updates what the finding shows and never closes it.
``refused`` means no work order exists. Every request has its own ``request_id``;
an answer to another one is ignored.
"""

import uuid
from datetime import date
from typing import Self

from pydantic import Field, model_validator

from src.models import BaseModel

WORK_ORDER_OPEN_TOPIC = "workorders.open"
WORK_ORDER_CHANGED_EVENT = "workorders.order_changed"
#: Published here when a person finds a finding solved.
FINDING_SOLVED_EVENT = "inspections.finding_solved"
#: Published here when what an order was asked for changes.
FINDING_CHANGED_EVENT = "inspections.finding_changed"
#: Published here when a finding an order was asked for is accepted as it is.
FINDING_ACCEPTED_EVENT = "inspections.finding_accepted"
#: The product that has to be on for a request to be sent.
WORK_ORDERS_APP = "workorders"
FINDING_KIND = "inspections.finding"
#: What work orders take with one request (``WorkOrderOpenPayload``). A finding stays
#: inside it, or its request would be refused for good while it says "work ordered".
MAX_PHOTOS = 50
#: The first day that is too late for ``solve_before``.
SOLVE_BEFORE_END = date(2200, 1, 1)
#: Work order statuses that mean the job is reported done.
DONE_STATUSES = frozenset({"done", "closed"})
#: No work order was made: the product is off or would not take it.
REFUSED_STATUS = "refused"
#: The order was dropped: the finding is open again.
CANCELLED_STATUS = "cancelled"
#: Finding severity to work order priority.
PRIORITIES = {"low": "low", "medium": "normal", "high": "high", "critical": "urgent"}


class WorkOrderOpen(BaseModel):
    organisation_id: str
    source_kind: str
    source_id: str
    request_id: str
    #: Rises with every request for this finding, so one that arrives late is known.
    request_number: int
    #: The changes of the finding this request knows of (``FindingChanged.number``).
    change_number: int
    title: str
    description: str
    place: str | None = None
    priority: str
    #: ISO date, Grenada.
    solve_before: str
    #: The receiver copies the files: nobody gains a right to these.
    photo_ids: list[str]
    latitude: float | None = None
    longitude: float | None = None
    #: Why the last repair did not solve it. An order still waiting to be closed goes
    #: back to work with these words.
    reason: str | None = None


class WorkOrderCompletion(BaseModel):
    by: uuid.UUID


class WorkOrderChanged(BaseModel):
    organisation_id: str
    source_kind: str = Field(max_length=60)
    source_id: str = Field(max_length=100)
    request_id: str = Field(min_length=1, max_length=100)
    order_id: str | None = Field(default=None, min_length=1, max_length=100)
    order_number: str | int | None = None
    status: str = Field(min_length=1, max_length=20)
    version: int | None = Field(default=None, ge=0)
    reason: str | None = Field(default=None, max_length=2000)
    #: Who did the repair; that person cannot mark the finding solved.
    repaired_by: uuid.UUID | None = None
    completions: list[WorkOrderCompletion] = Field(default_factory=list)
    #: Who has the order at this version: a member or a team, or nobody.
    assigned_to: uuid.UUID | None = None
    team: str | None = Field(default=None, max_length=100)

    @model_validator(mode="after")
    def names_the_order(self) -> Self:
        if self.status != REFUSED_STATUS and (
            self.order_id is None or self.version is None
        ):
            raise ValueError("a work order needs order_id and version")
        return self


class FindingChanged(BaseModel):
    """How a finding stands now, not what changed: news can arrive late or be lost."""

    organisation_id: str
    finding_id: str
    #: Rises with every change of this finding, so older news is known.
    number: int
    priority: str
    #: ISO date, Grenada.
    solve_before: str
    #: Every photo it has. None for the finding of a person's work.
    photo_ids: list[str]
    changed_by: uuid.UUID | None = None


class FindingAccepted(BaseModel):
    """The reason stays in the finding, which not everybody may read."""

    organisation_id: str
    finding_id: str
    accepted_by: uuid.UUID


class FindingSolved(BaseModel):
    organisation_id: str
    finding_id: str
    order_id: str | None = None
    request_id: str | None = None
    #: The last version of the order the checker's finding had heard of.
    order_version: int | None = None
    solved_by: uuid.UUID
