"""The work order contract has no dependency on a work order implementation."""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field

from src.models import BaseModel, UtcDateTime

TOPIC = "workorders.open"
SOURCE = "fleet.defect"


class WorkOrderOpen(BaseModel):
    organisation_id: str
    source_kind: Literal["fleet.defect"] = "fleet.defect"
    source_id: UUID
    request_id: UUID
    #: Rises with every request for this defect, so one that arrives late is known.
    request_number: int
    title: str
    description: str
    place: str | None = None
    priority: Literal["urgent", "normal"]


class Completion(BaseModel):
    by: UUID
    at: UtcDateTime
    recorded_at: UtcDateTime | None = None


class OrderChanged(BaseModel):
    organisation_id: str
    repaired_by: UUID | None
    assigned_to: UUID | None = None
    repaired_at: UtcDateTime | None = None
    completions: list[Completion] = Field(default_factory=list)
    source_kind: str
    source_id: UUID
    request_id: UUID
    order_id: str | None = Field(default=None, max_length=100)
    order_number: Annotated[str, Field(max_length=100)] | int | None = None
    status: str = Field(min_length=1, max_length=40, pattern="^[a-z_]+$")
    version: int | None = Field(ge=0, le=9223372036854775807)
    reason: str | None = Field(default=None, max_length=2000)
