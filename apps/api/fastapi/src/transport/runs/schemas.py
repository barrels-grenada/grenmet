"""API shapes of the staff bus runs. Times are instants; Grenada dates name days."""

from datetime import date
from enum import Enum
from uuid import UUID

from pydantic import AwareDatetime, Field, model_validator

from src.models import BaseModel, UtcDateTime
from src.transport.models import (
    RunStatus,
    RunStepKind,
    TransportDirection,
    TransportTripStatus,
)


class RunStanding(str, Enum):
    """How the office reads a run now."""

    SCHEDULED = "scheduled"
    LATE = "late"
    UNDER_WAY = "under_way"
    ENDED = "ended"
    MISSED = "missed"


class NextBusBasis(str, Enum):
    TIMETABLE = "timetable"
    LAST_MARKED_STOP = "last_marked_stop"


class RunStopView(BaseModel):
    sequence: int
    stopId: int
    stopName: str
    scheduledAt: UtcDateTime | None
    timepoint: bool
    reachedAt: UtcDateTime | None


class RunView(BaseModel):
    runId: int | None
    tripId: int
    serviceDate: date
    routeId: int
    routeNumber: int
    routeName: str
    direction: TransportDirection
    shiftName: str
    busLabel: str | None
    departsAt: UtcDateTime
    arrivesAt: UtcDateTime | None
    timetableStatus: TransportTripStatus
    status: RunStatus
    startedAt: UtcDateTime | None
    endedAt: UtcDateTime | None
    stops: list[RunStopView]


class OfficeRunView(RunView):
    standing: RunStanding
    startedLate: bool
    driverUserId: UUID | None
    driverName: str | None
    checkIns: int


class DriverRuns(BaseModel):
    day: date
    officePhone: str | None
    runs: list[RunView]


class RunBoard(BaseModel):
    day: date
    runs: list[OfficeRunView]


class RunStepInput(BaseModel):
    runId: int = Field(ge=1, le=2_147_483_647)
    step: RunStepKind
    stopSequence: int | None = Field(
        default=None, ge=1, le=500, description="Required when step is stop."
    )
    deviceTime: AwareDatetime = Field(
        description="The phone's time of the mark, kept as evidence only."
    )

    @model_validator(mode="after")
    def _stop_names_a_sequence(self) -> RunStepInput:
        if (self.step is RunStepKind.STOP) != (self.stopSequence is not None):
            raise ValueError("stopSequence goes with step stop, and only with it")
        return self


class RunStepResult(BaseModel):
    applied: bool = Field(
        description="False when the run had already passed this mark; nothing changed."
    )
    run: RunView


class RunDriverInput(BaseModel):
    tripId: int = Field(ge=1, le=2_147_483_647)
    serviceDate: date
    driverUserId: UUID
    busLabel: str | None = Field(
        default=None, max_length=40, description="What is painted on the bus."
    )


class CheckInInput(BaseModel):
    tripId: int = Field(ge=1, le=2_147_483_647)
    serviceDate: date
    stopId: int = Field(ge=1, le=2_147_483_647)


class CheckInView(BaseModel):
    tripId: int
    serviceDate: date
    stopId: int
    checkedInAt: UtcDateTime


class NextBus(BaseModel):
    """What is planned and what was seen. No arrival time is estimated."""

    tripId: int
    serviceDate: date
    routeNumber: int
    routeName: str
    direction: TransportDirection
    shiftName: str
    busLabel: str | None
    basis: NextBusBasis
    scheduledAt: UtcDateTime = Field(description="The planned time at this stop.")
    timeApproximate: bool
    departsAt: UtcDateTime = Field(description="When it leaves its first stop.")
    timetableStatus: TransportTripStatus
    underWay: bool
    minutesLateToStart: int | None = Field(
        description="Set when it has not started and its departure time has passed."
    )
    lastStopName: str | None
    lastStopReachedAt: UtcDateTime | None
    minutesLateAtLastStop: int | None = Field(description="Negative when early.")
    stopsBefore: int = Field(description="Stops still to pass before this one.")


class NextBusBoard(BaseModel):
    stopId: int
    stopName: str
    checkedAt: UtcDateTime
    publicHoliday: bool
    officePhone: str | None
    buses: list[NextBus]
    firstBusTomorrow: NextBus | None = Field(
        description="Given when no bus is left today."
    )
    message: str | None
