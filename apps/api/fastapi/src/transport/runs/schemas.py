"""API shapes of the staff bus runs. Times are instants; Grenada dates name days."""

from datetime import date
from enum import Enum
from uuid import UUID

from pydantic import AwareDatetime, Field, model_validator

from src.idempotency import MAX_KEY_LENGTH
from src.models import BaseModel, UtcDateTime
from src.transport.models import (
    RunStatus,
    RunStepKind,
    TransportDirection,
    TransportTripStatus,
)
from src.transport.timetable.schemas import (
    LostAssignment,
    ServiceDay,
    ServiceTime,
    TransportWeekday,
)

PLANNED_AT_STOP = (
    "The planned time at this stop. Null when the timetable gives none for a stop "
    "on the way from the airport."
)


class RunStanding(str, Enum):
    """How the office reads a run now."""

    SCHEDULED = "scheduled"
    LATE = "late"
    UNDER_WAY = "under_way"
    ENDED = "ended"
    MISSED = "missed"
    CANCELLED = "cancelled"


class NextBusBasis(str, Enum):
    TIMETABLE = "timetable"
    LAST_MARKED_STOP = "last_marked_stop"


class RunStopView(BaseModel):
    sequence: int
    stopId: int
    stopName: str
    scheduledAt: UtcDateTime | None
    timepoint: bool
    reachedAt: UtcDateTime | None = Field(
        description="When the driver pressed, or when the server got it."
    )
    reachedLate: bool = Field(description="The mark arrived well after it was pressed.")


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
    startedPressedAt: UtcDateTime | None = Field(
        description="The phone's time of Start, when believable. startedAt is the server's."
    )
    endedPressedAt: UtcDateTime | None = Field(
        description="The phone's time of End, when believable. endedAt is the server's."
    )
    cancelledAt: UtcDateTime | None
    cancelReason: str | None
    undoStopSequence: int | None = Field(
        description="The stop mark that step undo can still take back."
    )
    undoStopKey: str | None = Field(
        description="The Idempotency-Key of that stop mark, for correctsKey."
    )
    undoStopUntil: UtcDateTime | None
    reopenUntil: UtcDateTime | None = Field(
        description="Until when step reopen can open this ended run again."
    )
    reopenKey: str | None = Field(
        description="The Idempotency-Key of the end that reopen would take back."
    )
    stops: list[RunStopView]


class OfficeRunView(RunView):
    standing: RunStanding
    startedLate: bool
    driverUserId: UUID | None
    driverName: str | None
    checkIns: int
    handlerUserId: UUID | None = Field(
        description="Who in the office is dealing with the run."
    )
    handlerName: str | None
    handledAt: UtcDateTime | None


class DriverRuns(BaseModel):
    day: date
    checkedAt: UtcDateTime = Field(description="The server's time of this answer.")
    officePhone: str | None
    runs: list[RunView]


class RunBoard(BaseModel):
    day: date
    checkedAt: UtcDateTime
    runs: list[OfficeRunView]
    lostAssignments: list[LostAssignment] = Field(
        description="Drivers whose run that day is no longer in the timetable."
    )


class RunStepInput(BaseModel):
    runId: int = Field(ge=1, le=2_147_483_647)
    step: RunStepKind
    stopSequence: int | None = Field(
        default=None, ge=1, le=500, description="Required when step is stop or undo."
    )
    stopId: int | None = Field(
        default=None,
        ge=1,
        le=2_147_483_647,
        description="The stop the driver saw at that place. Required with stopSequence.",
    )
    deviceTime: AwareDatetime = Field(
        description="The phone's time of the mark, kept as evidence only."
    )
    correctsKey: str | None = Field(
        default=None,
        min_length=1,
        max_length=MAX_KEY_LENGTH,
        description=(
            "Only with step undo or reopen: the Idempotency-Key of the mark it takes "
            "back. When another mark has taken its place, nothing changes."
        ),
    )

    @model_validator(mode="after")
    def _stop_names_a_sequence(self) -> RunStepInput:
        names_a_stop = self.step in (RunStepKind.STOP, RunStepKind.UNDO)
        if names_a_stop != (self.stopSequence is not None):
            raise ValueError("stopSequence goes with step stop or undo, and only then")
        if (self.stopId is None) != (self.stopSequence is None):
            raise ValueError("stopId and stopSequence go together")
        corrects = self.step in (RunStepKind.UNDO, RunStepKind.REOPEN)
        if self.correctsKey is not None and not corrects:
            raise ValueError("correctsKey goes with step undo or reopen only")
        return self


class RunStepResult(BaseModel):
    applied: bool = Field(
        description="False when the run had already passed this mark; nothing changed."
    )
    run: RunView


class RunDriverInput(BaseModel):
    tripId: int = Field(ge=1, le=2_147_483_647)
    serviceDate: ServiceDay
    driverUserId: UUID
    busLabel: str | None = Field(
        default=None, max_length=40, description="What is painted on the bus."
    )


class RunCancellationInput(BaseModel):
    tripId: int = Field(ge=1, le=2_147_483_647)
    serviceDate: ServiceDay
    reason: str = Field(
        min_length=1,
        max_length=200,
        description="Shown to riders and the driver. No personal details.",
    )


class CheckInUndoInput(BaseModel):
    tripId: int = Field(ge=1, le=2_147_483_647)
    serviceDate: ServiceDay
    pressedAt: AwareDatetime | None = Field(
        default=None,
        description=(
            "pressedAt of the check-in to take back. A newer one stays. Without it, "
            "whatever check-in is there."
        ),
    )


class CheckInUndoView(BaseModel):
    tripId: int
    serviceDate: date
    removed: bool = Field(description="False when there was no check-in to remove.")


class CheckInInput(BaseModel):
    tripId: int = Field(ge=1, le=2_147_483_647)
    serviceDate: ServiceDay
    stopId: int = Field(ge=1, le=2_147_483_647)
    pressedAt: AwareDatetime | None = Field(
        default=None,
        description=(
            "The phone's time of the press. It only names this check-in, so that one "
            "taken back is not made again when it arrives twice."
        ),
    )


class CheckInView(BaseModel):
    runId: int = Field(description="Stays the same when a new timetable moves the run.")
    tripId: int
    serviceDate: date
    stopId: int
    checkedInAt: UtcDateTime
    undoUntil: UtcDateTime


class CancelledBus(BaseModel):
    runId: int = Field(description="The run of a check-in on this bus.")
    tripId: int
    serviceDate: date
    routeNumber: int
    routeName: str
    direction: TransportDirection
    shiftName: str
    scheduledAt: UtcDateTime | None = Field(description=PLANNED_AT_STOP)
    departsAt: UtcDateTime = Field(
        description="When it would have left its first stop."
    )
    reason: str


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
    scheduledAt: UtcDateTime | None = Field(description=PLANNED_AT_STOP)
    timeApproximate: bool
    departsAt: UtcDateTime = Field(description="When it leaves its first stop.")
    timetableStatus: TransportTripStatus
    underWay: bool
    minutesLateToStart: int | None = Field(
        description="Set when it has not started and its departure time has passed."
    )
    lastStopName: str | None
    lastStopReachedAt: UtcDateTime | None
    lastStopReportedLate: bool
    minutesLateAtLastStop: int | None = Field(
        description="Negative when early; null when that stop has no planned time."
    )
    stopsBefore: int = Field(description="Stops still to pass before this one.")


class NextBusBoard(BaseModel):
    stopId: int
    stopName: str
    checkedAt: UtcDateTime
    publicHoliday: bool
    publicHolidayTomorrow: bool = Field(
        description="From the holidays HR has entered; false when none is entered."
    )
    officePhone: str | None
    buses: list[NextBus]
    cancelled: list[CancelledBus] = Field(
        description="Buses still due at this stop today that will not run."
    )
    justCalled: list[NextBus] = Field(
        description=(
            "Buses whose driver marked the rider's boarding stop in the last ten "
            "minutes: this stop to work, the first stop home. A check-in is still "
            "taken. lastStop names that boarding stop."
        )
    )
    firstBusTomorrow: NextBus | None = Field(
        description=(
            "Given when fewer than three buses are left today. Null then means "
            "that no bus calls here tomorrow."
        )
    )
    message: str | None


class RiderStopOption(BaseModel):
    stopId: int
    stopName: str
    landmark: str | None
    directions: list[TransportDirection]


class RiderStopList(BaseModel):
    stops: list[RiderStopOption] = Field(
        description="Stops of the timetable published for today."
    )


class SavedStop(BaseModel):
    stopId: int | None
    stopName: str | None
    direction: TransportDirection | None


class SavedStopInput(BaseModel):
    """Both set to save a stop, both null to forget it."""

    stopId: int | None = Field(ge=1, le=2_147_483_647)
    direction: TransportDirection | None

    @model_validator(mode="after")
    def _both_or_neither(self) -> SavedStopInput:
        if (self.stopId is None) != (self.direction is None):
            raise ValueError("stopId and direction go together")
        return self


class StopTime(BaseModel):
    time: ServiceTime | None = Field(description=PLANNED_AT_STOP)
    departs: ServiceTime = Field(description="When the bus leaves its first stop.")
    timeApproximate: bool
    routeNumber: int
    routeName: str
    direction: TransportDirection
    shiftName: str
    towards: str = Field(description="The run's last stop.")
    timetableStatus: TransportTripStatus


class StopDayType(BaseModel):
    name: str
    days: list[TransportWeekday]
    publicHolidays: bool
    times: list[StopTime]


class StopTimetable(BaseModel):
    stopId: int
    stopName: str
    dayTypes: list[StopDayType]


class RunHandlerInput(BaseModel):
    tripId: int = Field(ge=1, le=2_147_483_647)
    serviceDate: ServiceDay
    handling: bool = Field(description="True: I am dealing with it. False: I am not.")
    seenHandlerUserId: UUID | None = Field(
        default=None,
        description=(
            "Who the page showed as dealing with it, null for nobody. When sent and "
            "it is somebody else by now, the answer is 409."
        ),
    )


class DriverOption(BaseModel):
    userId: UUID
    name: str | None
    departmentName: str | None = Field(
        description="To tell apart drivers of one name; null without an employment record."
    )


class DriverList(BaseModel):
    drivers: list[DriverOption]


class RunDriverSeriesInput(BaseModel):
    """One driver for the same trip on several days."""

    tripId: int = Field(ge=1, le=2_147_483_647)
    fromDate: ServiceDay
    toDate: ServiceDay
    weekdays: list[TransportWeekday] | None = Field(
        default=None,
        min_length=1,
        max_length=7,
        description="Only these days of the week; every day without it.",
    )
    driverUserId: UUID
    busLabel: str | None = Field(default=None, max_length=40)

    @model_validator(mode="after")
    def _in_order(self) -> RunDriverSeriesInput:
        if self.toDate < self.fromDate:
            raise ValueError("toDate is before fromDate")
        return self


class SkippedDay(BaseModel):
    serviceDate: date
    reason: str


class RunDriverSeries(BaseModel):
    assigned: list[date]
    skipped: list[SkippedDay]


class MyAccess(BaseModel):
    """What to show this person. Every route still checks its own key."""

    canDrive: bool
    canRide: bool
    canUseOffice: bool
