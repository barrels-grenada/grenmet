from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field

from src.janitorial.ids import INT_MAX, RowId
from src.models import BaseModel, UtcDateTime

Clock = Annotated[str, Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")]
Name = Annotated[str, Field(min_length=1, max_length=100)]
Note = Annotated[str | None, Field(max_length=4000)]
Revision = Annotated[int, Field(ge=1, le=INT_MAX)]
AreaIds = Annotated[list[RowId], Field(max_length=1000)]
AssignmentStatus = Literal["scheduled", "cancelled"]


class JanitorialShiftPattern(BaseModel):
    id: int
    siteId: int
    name: str
    # HH:MM; a shift ending before it starts runs past midnight.
    startsAt: str
    endsAt: str
    active: bool
    revision: int


class ShiftPatternCreate(BaseModel):
    siteId: RowId
    name: Name
    startsAt: Clock
    endsAt: Clock


class ShiftPatternUpdate(BaseModel):
    name: Name
    startsAt: Clock
    endsAt: Clock
    active: bool
    expectedRevision: Revision


class JanitorialZone(BaseModel):
    id: int
    siteId: int
    name: str
    areaIds: list[int]
    active: bool
    revision: int


class ZoneCreate(BaseModel):
    siteId: RowId
    name: Name
    areaIds: AreaIds = []


class ZoneUpdate(BaseModel):
    name: Name
    areaIds: AreaIds
    active: bool
    expectedRevision: Revision


class JanitorialShiftAssignment(BaseModel):
    id: UUID
    workDate: date
    shiftPatternId: int
    staffId: UUID
    zoneId: int
    status: AssignmentStatus
    note: str | None
    revision: int


class ShiftAssignmentCreate(BaseModel):
    workDate: date
    shiftPatternId: RowId
    staffId: UUID
    zoneId: RowId
    note: Note = None


class ShiftAssignmentUpdate(BaseModel):
    # To move work to another person, cancel this assignment and add a new one.
    shiftPatternId: RowId
    zoneId: RowId
    status: AssignmentStatus
    note: Note = None
    expectedRevision: Revision


class JanitorialShiftBoard(BaseModel):
    patterns: list[JanitorialShiftPattern]
    zones: list[JanitorialZone]
    assignments: list[JanitorialShiftAssignment]


AreaStatus = Literal[
    "done",
    "under_way",
    "unfinished",
    "due",
    "late",
    "missed",
    "not_planned",
    "unknown",
]


class JanitorialOverviewPerson(BaseModel):
    staffId: UUID
    # From Barrels Login; null if the account no longer exists.
    name: str | None
    # The latest scan on this shift, in the buildings the caller may see.
    lastScanArea: str | None
    lastScanAt: UtcDateTime | None


class JanitorialOverviewVisit(BaseModel):
    visitId: UUID
    staffId: UUID
    name: str | None
    startedAt: UtcDateTime
    completedAt: UtcDateTime | None
    # Set for a scan that waited for signal: when the label was read.
    scannedAt: UtcDateTime | None
    photos: int


class JanitorialOverviewArea(BaseModel):
    areaId: int
    areaCode: str
    areaName: str
    status: AreaStatus
    # The most frequent task of the area's plan; null when it has none.
    rhythmMinutes: int | None
    # When the area is next due on this shift; null once nothing more is due.
    dueAt: UtcDateTime | None
    # Only when status is late.
    minutesLate: int | None
    assigned: list[JanitorialOverviewPerson]
    visitedBy: list[JanitorialOverviewPerson]
    # Server times of the latest visit of this shift.
    lastStartedAt: UtcDateTime | None
    lastCompletedAt: UtcDateTime | None
    # A scan reached the server after it was made (no signal); claimed by the phone.
    sentLater: bool
    # This shift's visits, oldest first.
    visits: list[JanitorialOverviewVisit]
    # Open reports at the area, from any shift.
    openProblems: int


class JanitorialOverviewCounts(BaseModel):
    done: int
    underWay: int
    unfinished: int
    due: int
    late: int
    missed: int
    notPlanned: int
    unknown: int
    openProblems: int


class JanitorialShiftOverview(BaseModel):
    buildingId: int
    workDate: date
    shiftPatternId: int
    shiftName: str
    startsAt: UtcDateTime
    endsAt: UtcDateTime
    # 0 means nobody is on this shift in this building.
    cleanersRostered: int
    counts: JanitorialOverviewCounts
    areas: list[JanitorialOverviewArea]
