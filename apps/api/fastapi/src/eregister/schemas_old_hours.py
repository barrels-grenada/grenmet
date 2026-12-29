"""API shapes for old hours: typed or uploaded, then approved by a second person."""

from datetime import date as CalendarDate
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, ConfigDict, Field, StringConstraints

from src.models import BaseModel, UtcDateTime

from .schemas import SynopValidationIssue, SynopWorkbook

#: The hours of a day: what one approval may cover.
MAX_APPROVED = 24

Origin = Literal["typed", "sheet"]
SheetHourStatus = Literal[
    "ready", "problem", "not_observed", "in_register", "waiting", "unreadable"
]


class OldHourCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    observed_at: Annotated[UtcDateTime, AwareDatetime()]
    workbook: SynopWorkbook


class OldHour(BaseModel):
    """An old hour that waits for a second person."""

    id: UUID
    observed_at: UtcDateTime
    workbook: SynopWorkbook
    coded: str | None = Field(default=None, description="The coded FM 12 row.")
    issues: list[SynopValidationIssue]
    origin: Origin
    file_name: str | None = None
    sheet_row: int | None = None
    entered_by_name: str | None = None
    entered_at: UtcDateTime
    own: bool = Field(
        description="You entered it, so another person has to approve it."
    )


class OldHoursDay(BaseModel):
    day: CalendarDate = Field(description="A day in Grenada local time (UTC-4).")
    waiting: int
    own: int = Field(description="How many of them you entered yourself.")


class OldHoursWaiting(BaseModel):
    days: list[OldHoursDay] = Field(description="Every day with hours that wait.")
    hours: list[OldHour] = Field(description="The hours of the day asked for.")


class SheetHour(BaseModel):
    """One row of the uploaded sheet and what would happen to it."""

    row: int
    status: SheetHourStatus
    observed_at: UtcDateTime | None = None
    issues: list[SynopValidationIssue]


class SheetGap(BaseModel):
    """Hours of the month that no row has, first to last."""

    first: UtcDateTime
    last: UtcDateTime
    hours: int


class SheetReport(BaseModel):
    month: str | None = Field(
        description="The month of most rows, YYYY-MM, local time."
    )
    ready: int = Field(description="Rows that are saved, or would be.")
    hours: list[SheetHour]
    gaps: list[SheetGap]
    saved: bool = Field(description="False for a check, which saves nothing.")


class OldHoursApproval(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ids: list[UUID] = Field(min_length=1, max_length=MAX_APPROVED)


class OldHourNotApproved(BaseModel):
    id: UUID
    observed_at: UtcDateTime | None = None
    reason: str


class OldHoursApproved(BaseModel):
    approved: int
    not_approved: list[OldHourNotApproved]


class OldHourRefusal(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=3, max_length=1000)
    ]
