"""Staff bus runs: the day's runs, the driver's marks, riders and the office.

A run is one trip of the published timetable on one service date. Its row is
made when a driver is assigned or a rider checks in; until then the run exists
only in the timetable. Times may pass 24:00, so yesterday's run can still be
open today. Functions flush; the router commits.
"""

import logging
import uuid
from collections import defaultdict
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, replace
from datetime import date, datetime, time, timedelta
from itertools import chain

from sqlalchemy import ColumnElement, ScalarSelect, delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from src import public_holidays
from src.auth import shown_names
from src.auth.eligibility import has_effective_permission
from src.auth.models import Role, User, UserRoleAssignment, UserRoleLink
from src.auth.policy import (
    assignment_in_effect_clause,
    has_permission,
    require_permission,
)
from src.exceptions import NotFoundError
from src.organisations import grants
from src.staff.models import Department, EmploymentRecord, live_employment_clause
from src.transport.config import transport_settings
from src.transport.exceptions import TransportConflict
from src.transport.models import (
    CheckIn,
    CheckInUndo,
    Route,
    Run,
    RunStatus,
    RunStep,
    RunStepKind,
    RunStopArrival,
    ServiceCalendar,
    Shift,
    Stop,
    TimetableStopTime,
    TimetableTrip,
    TransportDirection,
)
from src.transport.timetable import follow
from src.transport.timetable import schemas as timetable_schemas
from src.transport.timetable import service as timetable
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA

from . import schemas, transitions

logger = logging.getLogger(__name__)

DRIVER_ROLE = "transport-driver"
#: Riders may check in this long before departure.
CHECK_IN_BEFORE = timedelta(minutes=30)
#: A run's marks and check-ins stay plausible this long after its last time.
OPEN_AFTER = timedelta(hours=2)
#: A mark that reached the server this long after it was pressed is called late.
LATE_REPORT_AFTER = timedelta(minutes=2)
#: How far ahead the office assigns drivers.
ASSIGN_AHEAD = timedelta(days=14)
#: A rider may press "I am on the bus" this long after the driver marked the stop.
CALLED_OPEN = timedelta(minutes=10)
#: The phone sends waiting work for 12 hours; a run is over well within the rest.
UNDO_KEPT = timedelta(days=1)
# How many buses one next-bus answer names.
BUSES_NAMED = 3


def now() -> datetime:
    return datetime.now(GRENADA)


def _today() -> date:
    return now().astimezone(GRENADA).date()


def _late_after() -> timedelta:
    return timedelta(minutes=transport_settings.LATE_START_MINUTES)


def _undo_window() -> timedelta:
    return timedelta(minutes=transport_settings.UNDO_MINUTES)


def _minutes(length: timedelta) -> int:
    return int(length.total_seconds() // 60)


def _at(day: date, seconds: int) -> datetime:
    return datetime.combine(day, time(), tzinfo=GRENADA) + timedelta(seconds=seconds)


# --- The day ----------------------------------------------------------------


def planned_seconds(
    trip: TimetableTrip, stops: Iterable[TimetableStopTime]
) -> list[int | None]:
    """The planned time at each stop, None where the timetable gives none. On the
    way to the airport such a stop takes the last time given before it: the bus is
    not there sooner, so nobody misses it. On the way home people get off there, and
    that time would be a wrong arrival."""
    planned: list[int | None] = []
    known = trip.depart_seconds
    home = trip.direction == TransportDirection.OUTBOUND
    for index, stop in enumerate(stops):
        if stop.departure_seconds is None and home and index > 0:
            planned.append(None)
            continue
        if stop.departure_seconds is not None:
            known = stop.departure_seconds
        planned.append(known)
    return planned


@dataclass
class DayRun:
    day: date
    trip: TimetableTrip
    route: Route
    shift_name: str
    run: Run | None
    stops: list[tuple[TimetableStopTime, str]]
    #: When the server got each mark; order and undo go by this.
    reached: dict[int, datetime]
    pressed: dict[int, datetime]
    #: The Idempotency-Key of the mark that stands: by stop, and None for the end.
    keys: dict[int | None, str]
    #: Cancelled, and several buses of the timetable in force could be this one.
    in_doubt: bool = False
    #: The bus of the timetable in force that this run stands in for, with its stops.
    #: ``stops`` are those it was driven on.
    stands_for: tuple[TimetableTrip, list[tuple[TimetableStopTime, str]]] | None = None

    def shown(self, stop: int) -> datetime | None:
        """What people are told: the time pressed, else the server's."""
        return self.pressed.get(stop) or self.reached.get(stop)

    def reported_late(self, stop: int) -> bool:
        shown = self.shown(stop)
        return shown is not None and self.reached[stop] - shown > LATE_REPORT_AFTER

    @property
    def departs(self) -> datetime:
        return _at(self.day, self.trip.depart_seconds)

    def calls(self) -> Iterator[tuple[TimetableStopTime, str, datetime | None]]:
        """Each stop with its name and its planned time."""
        planned = planned_seconds(self.trip, (stop for stop, _ in self.stops))
        for (stop, name), seconds in zip(self.stops, planned, strict=True):
            yield stop, name, None if seconds is None else _at(self.day, seconds)

    @property
    def last_time(self) -> datetime:
        """When the timetable expects the run to be over."""
        times = [
            stop.departure_seconds
            for stop, _ in self.stops
            if stop.departure_seconds is not None
        ]
        seconds = max(
            [*times, self.trip.arrive_seconds or self.trip.depart_seconds + 3600]
        )
        return _at(self.day, seconds)

    def in_force(self) -> DayRun | None:
        """The bus this run stands in for, read from the timetable in force."""
        if self.stands_for is None:
            return None
        trip, stops = self.stands_for
        return replace(self, trip=trip, stops=stops, stands_for=None)

    @property
    def cancellation_end(self) -> datetime:
        """When both timetables say the cancelled bus would have finished."""
        current = self.in_force()
        return max(self.last_time, current.last_time) if current else self.last_time

    @property
    def status(self) -> RunStatus:
        return RunStatus(self.run.status) if self.run else RunStatus.SCHEDULED

    @property
    def last_mark(self) -> int | None:
        """The stop marked last in time, which may not be the furthest one."""
        if not self.reached:
            return None
        return max(self.reached, key=lambda stop: (self.reached[stop], stop))

    @property
    def undo_stop_until(self) -> datetime | None:
        mark = self.last_mark
        if mark is None or self.status is RunStatus.CANCELLED:
            return None
        until = self.reached[mark] + _undo_window()
        return until if now() <= until else None

    @property
    def reopen_until(self) -> datetime | None:
        if self.status is not RunStatus.ENDED:
            return None
        assert self.run is not None
        assert self.run.ended_at is not None
        until = self.run.ended_at + _undo_window()
        return until if now() <= until else None

    @property
    def open_past_midnight(self) -> bool:
        """Yesterday's run that still belongs to today's screens."""
        if self.status is RunStatus.ENDED:
            return self.reopen_until is not None
        if self.status is RunStatus.UNDER_WAY:
            return True
        midnight = _at(self.day, 24 * 3600)
        end = (
            self.cancellation_end
            if self.status is RunStatus.CANCELLED
            else self.last_time
        )
        return end >= midnight and end + OPEN_AFTER >= now()


def _newest_key(*mark: ColumnElement[bool]) -> ScalarSelect[str | None]:
    """The key of a mark: one made again after an undo takes the place of the first."""
    return (
        select(RunStep.idempotency_key)
        .where(*mark, RunStep.applied)
        .order_by(RunStep.id.desc())
        .limit(1)
        .scalar_subquery()
    )


async def _day_runs(
    session: AsyncSession, main: AsyncSession, day: date
) -> list[DayRun]:
    """The runs of ``day``: the published timetable's trips on that day's
    calendars, with any run rows. A run that has started stays when a newer
    publication replaces or drops its trip."""
    version_id = await timetable.version_id_on(session, day)
    trips: list[TimetableTrip] = []
    if version_id is not None:
        if await public_holidays.is_holiday(main, day):
            runs_today = ServiceCalendar.runs_on_public_holidays
        else:
            weekday = list(timetable_schemas.TransportWeekday)[day.weekday()]
            runs_today = getattr(ServiceCalendar, weekday.value)
        trips = list(
            await session.scalars(
                select(TimetableTrip)
                .join(
                    ServiceCalendar,
                    ServiceCalendar.id == TimetableTrip.service_calendar_id,
                )
                .where(TimetableTrip.version_id == version_id, runs_today)
            )
        )
    # A mark and its key come from one query: between two, another could take its place.
    existing = await session.execute(
        select(
            Run,
            TimetableTrip,
            _newest_key(RunStep.run_id == Run.id, RunStep.step == RunStepKind.END),
        )
        .join(TimetableTrip, TimetableTrip.id == Run.trip_id)
        .where(Run.service_date == day)
    )
    chosen: dict[int, tuple[TimetableTrip, Run | None]] = {
        trip.id: (trip, None) for trip in trips
    }
    rows = sorted(existing.tuples().all(), key=lambda row: row[1].id not in chosen)
    found: dict[int, dict[int, int]] = {}
    in_doubt: set[int] = set()
    stands_for: dict[int, TimetableTrip] = {}
    keys: dict[int, dict[int | None, str]] = defaultdict(dict)
    for run, trip, end_key in rows:
        if end_key is not None:
            keys[run.id][None] = end_key
        if trip.id not in chosen:
            # Publishing moves the rows (``timetable/follow.py``). What it leaves, a
            # run due or under way then, stands in for the same bus. Without one it
            # stays: its driver may have started it without signal. A run dropped
            # before it was due never comes back.
            unstarted = run.status in (RunStatus.SCHEDULED, RunStatus.CANCELLED)
            dropped = (
                unstarted
                and run.started_at is None
                and not await follow.was_due_when_dropped(session, run, trip)
            )
            if dropped and run.status == RunStatus.SCHEDULED:
                continue
            replaced = None
            if version_id is not None and not dropped:
                if trip.version_id not in found:
                    found[trip.version_id] = await follow.followed(
                        session, trip.version_id, version_id, day
                    )
                replaced = found[trip.version_id].get(trip.id)
            if replaced in chosen and chosen[replaced][1] is None:
                stands_for[run.id] = chosen.pop(replaced)[0]
            elif run.status == RunStatus.SCHEDULED and run.assigned_at is None:
                # Not by the driver: an old run has lost its driver's id.
                continue
            elif run.status == RunStatus.CANCELLED:
                beside = [
                    taken
                    for other, taken in chosen.values()
                    if other.version_id == version_id
                    and follow.slot(other) == follow.slot(trip)
                ]
                # Until the office has cancelled one of them again.
                if beside and not any(
                    taken and taken.status == RunStatus.CANCELLED for taken in beside
                ):
                    in_doubt.add(run.id)
        chosen[trip.id] = (trip, run)

    trip_ids = [*chosen, *(trip.id for trip in stands_for.values())]
    stops: dict[int, list[tuple[TimetableStopTime, str]]] = defaultdict(list)
    for stop_time, name in (
        await session.execute(
            select(TimetableStopTime, Stop.name)
            .join(Stop, Stop.id == TimetableStopTime.stop_id)
            .where(TimetableStopTime.trip_id.in_(trip_ids))
            .order_by(TimetableStopTime.stop_sequence)
        )
    ).tuples():
        stops[stop_time.trip_id].append((stop_time, name))
    reached: dict[int, dict[int, datetime]] = defaultdict(dict)
    pressed: dict[int, dict[int, datetime]] = defaultdict(dict)
    for arrival, key in (
        await session.execute(
            select(
                RunStopArrival,
                _newest_key(
                    RunStep.run_id == RunStopArrival.run_id,
                    RunStep.stop_sequence == RunStopArrival.stop_sequence,
                    RunStep.step == RunStepKind.STOP,
                ),
            ).where(
                RunStopArrival.run_id.in_([run.id for _, run in chosen.values() if run])
            )
        )
    ).tuples():
        reached[arrival.run_id][arrival.stop_sequence] = arrival.reached_at
        if arrival.pressed_at:
            pressed[arrival.run_id][arrival.stop_sequence] = arrival.pressed_at
        if key is not None:
            keys[arrival.run_id][arrival.stop_sequence] = key
    routes = {route.id: route for route in await session.scalars(select(Route))}
    shifts = {shift.id: shift.name for shift in await session.scalars(select(Shift))}
    return sorted(
        (
            DayRun(
                day=day,
                trip=trip,
                route=routes[trip.route_id],
                shift_name=shifts[trip.shift_id],
                run=run,
                stops=stops[trip.id],
                reached=reached[run.id] if run else {},
                pressed=pressed[run.id] if run else {},
                keys=keys[run.id] if run else {},
                in_doubt=run is not None and run.id in in_doubt,
                stands_for=(stands_for[run.id], stops[stands_for[run.id].id])
                if run and run.id in stands_for
                else None,
            )
            for trip, run in chosen.values()
        ),
        key=lambda item: (item.departs, item.route.number, item.trip.id),
    )


async def _current_runs(session: AsyncSession, main: AsyncSession) -> list[DayRun]:
    """Today's runs, and yesterday's that are still open."""
    today = _today()
    yesterday = await _day_runs(session, main, today - timedelta(days=1))
    return [
        *(item for item in yesterday if item.open_past_midnight),
        *await _day_runs(session, main, today),
    ]


async def _day_run(
    session: AsyncSession, main: AsyncSession, day: date, trip_id: int
) -> DayRun:
    for item in await _day_runs(session, main, day):
        if item.trip.id == trip_id:
            return item
    raise NotFoundError("No such run on that day")


def _view(item: DayRun) -> schemas.RunView:
    run = item.run
    arrive = item.trip.arrive_seconds
    return schemas.RunView(
        runId=run.id if run else None,
        tripId=item.trip.id,
        serviceDate=item.day,
        routeId=item.route.id,
        routeNumber=item.route.number,
        routeName=item.route.name,
        direction=item.trip.direction,
        shiftName=item.shift_name,
        busLabel=run.bus_label if run else None,
        departsAt=item.departs,
        arrivesAt=None if arrive is None else _at(item.day, arrive),
        timetableStatus=item.trip.status,
        status=item.status,
        startedAt=run.started_at if run else None,
        endedAt=run.ended_at if run else None,
        startedPressedAt=run.start_pressed_at if run else None,
        endedPressedAt=run.end_pressed_at if run else None,
        cancelledAt=run.cancelled_at if run else None,
        cancelReason=run.cancel_reason if run else None,
        undoStopSequence=item.last_mark if item.undo_stop_until else None,
        undoStopKey=item.keys.get(item.last_mark) if item.undo_stop_until else None,
        undoStopUntil=item.undo_stop_until,
        reopenUntil=item.reopen_until,
        reopenKey=item.keys.get(None) if item.reopen_until else None,
        stops=[
            schemas.RunStopView(
                sequence=stop.stop_sequence,
                stopId=stop.stop_id,
                stopName=name,
                scheduledAt=None
                if stop.departure_seconds is None
                else _at(item.day, stop.departure_seconds),
                timepoint=stop.timepoint,
                reachedAt=item.shown(stop.stop_sequence),
                reachedLate=item.reported_late(stop.stop_sequence),
            )
            for stop, name in item.stops
        ],
    )


async def _locked_run(session: AsyncSession, trip_id: int, day: date) -> Run:
    """The run's row, made if it is not there, locked until the commit."""
    await session.execute(
        insert(Run)
        .values(trip_id=trip_id, service_date=day, status=RunStatus.SCHEDULED)
        .on_conflict_do_nothing(index_elements=["trip_id", "service_date"])
    )
    run = await session.scalar(
        select(Run)
        .where(Run.trip_id == trip_id, Run.service_date == day)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    assert run is not None
    return run


# --- Driver -----------------------------------------------------------------


def get_my_access(user: User) -> schemas.MyAccess:
    def has(key: str) -> bool:
        return has_permission(current_user=user, permission_key=key)

    return schemas.MyAccess(
        canDrive=has("transport.drive"),
        canRide=has("transport.ride"),
        canUseOffice=has("transport.view"),
    )


async def list_my_runs(
    session: AsyncSession, main: AsyncSession, user: User
) -> schemas.DriverRuns:
    require_permission(current_user=user, permission_key="transport.drive")
    return schemas.DriverRuns(
        day=_today(),
        checkedAt=now(),
        officePhone=transport_settings.OFFICE_PHONE,
        runs=[
            _view(item)
            for item in await _current_runs(session, main)
            if item.run is not None and item.run.driver_user_id == user.id
        ],
    )


@dataclass
class StepOutcome:
    result: schemas.RunStepResult
    replayed: bool
    #: The stop this mark reached, for the event; a refused mark reached none.
    stop_id: int | None


async def add_run_step(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    key: str,
    payload: schemas.RunStepInput,
) -> StepOutcome:
    require_permission(current_user=user, permission_key="transport.drive")
    run = await session.scalar(
        select(Run)
        .where(Run.id == payload.runId, Run.driver_user_id == user.id)
        .with_for_update()
    )
    # One answer for a run that is not there, is someone else's or is too old.
    if run is None or not (
        _today() - timedelta(days=1) <= run.service_date <= _today()
    ):
        raise NotFoundError("Run not found")
    item = await _day_run(session, main, run.service_date, run.trip_id)
    stop_id = None
    if payload.stopSequence is not None:
        stop_id = next(
            (
                stop.stop_id
                for stop, _ in item.stops
                if stop.stop_sequence == payload.stopSequence
            ),
            None,
        )
        if stop_id is None:
            raise NotFoundError("That stop is not on this run")

    earlier = await session.scalar(
        select(RunStep).where(
            RunStep.actor_user_id == user.id, RunStep.idempotency_key == key
        )
    )
    if earlier is not None:
        if (earlier.run_id, earlier.step, earlier.stop_sequence) != (
            run.id,
            payload.step,
            payload.stopSequence,
        ):
            raise TransportConflict("This key was already used for another mark")
        return StepOutcome(
            schemas.RunStepResult(applied=earlier.applied, run=_view(item)),
            True,
            stop_id if earlier.applied and payload.step is RunStepKind.STOP else None,
        )

    if stop_id != payload.stopId:
        # Pressed on a stop list that a newer timetable has replaced since.
        raise TransportConflict("The stops of this run have changed")

    moment = now()
    applied = await _apply(session, run, item, payload, stop_id, moment)
    session.add(
        RunStep(
            run_id=run.id,
            actor_user_id=user.id,
            idempotency_key=key,
            step=payload.step,
            stop_sequence=payload.stopSequence,
            device_time=payload.deviceTime,
            received_at=moment,
            applied=applied,
        )
    )
    await session.flush()
    logger.info(
        "Bus run mark received",
        extra={"run_id": run.id, "step": payload.step.value, "applied": applied},
    )
    item = await _day_run(session, main, run.service_date, run.trip_id)
    return StepOutcome(
        schemas.RunStepResult(applied=applied, run=_view(item)),
        False,
        stop_id if applied and payload.step is RunStepKind.STOP else None,
    )


async def _apply(
    session: AsyncSession,
    run: Run,
    item: DayRun,
    payload: schemas.RunStepInput,
    stop_id: int | None,
    moment: datetime,
) -> bool:
    before = RunStatus(run.status)
    # The mark it was made on is gone, and another may stand in its place.
    if payload.correctsKey not in (None, item.keys.get(payload.stopSequence)):
        return False
    if payload.step is RunStepKind.UNDO:
        assert payload.stopSequence is not None
        return await _undo_stop(session, run, item, payload.stopSequence, moment)
    if payload.step is RunStepKind.REOPEN:
        return _reopen(run, item, moment)
    if payload.step is RunStepKind.STOP:
        if payload.stopSequence in item.reached:
            return False
        move: transitions.RunMove = (
            "record_late_stop" if before is RunStatus.ENDED else "mark_stop"
        )
    else:
        move = "start" if payload.step is RunStepKind.START else "end"
    if not transitions.move_run(run, move):
        return False
    if before is RunStatus.SCHEDULED and move != "end":
        run.started_at = moment
    if move == "start":
        run.start_pressed_at = _believable(item, payload.deviceTime, moment)
    if move == "end":
        run.ended_at = moment
        run.end_pressed_at = _believable(item, payload.deviceTime, moment)
    if payload.stopSequence is not None:
        session.add(
            RunStopArrival(
                run_id=run.id,
                stop_sequence=payload.stopSequence,
                stop_id=stop_id,
                reached_at=moment,
                pressed_at=_believable(item, payload.deviceTime, moment),
            )
        )
    return True


def _believable(item: DayRun, device: datetime, moment: datetime) -> datetime | None:
    """A phone's clock is not proof: keep its time only near the run and not
    long before the mark arrived."""
    earliest = max(item.departs - timedelta(hours=1), moment - OPEN_AFTER)
    if not earliest <= device <= moment + timedelta(minutes=1):
        return None
    return min(device, moment)


async def _undo_stop(
    session: AsyncSession, run: Run, item: DayRun, sequence: int, moment: datetime
) -> bool:
    """Take back the last stop mark. A mark that is not there changes nothing."""
    if sequence not in item.reached or run.status == RunStatus.CANCELLED:
        return False
    if sequence != item.last_mark:
        raise TransportConflict("Only the last stop mark can be undone")
    if moment > item.reached[sequence] + _undo_window():
        raise TransportConflict("It is too late to undo this mark")
    move: transitions.RunMove = "unmark_stop"
    if run.status == RunStatus.ENDED:
        move = "unmark_late_stop"
    elif len(item.reached) == 1 and not await session.scalar(
        select(RunStep.id)
        .where(
            RunStep.run_id == run.id,
            RunStep.step == RunStepKind.START,
            RunStep.applied,
        )
        .limit(1)
    ):
        move = "unstart"
    if not transitions.move_run(run, move):
        return False
    if move == "unstart":
        run.started_at = None
        run.start_pressed_at = None
    await session.execute(
        delete(RunStopArrival).where(
            RunStopArrival.run_id == run.id,
            RunStopArrival.stop_sequence == sequence,
        )
    )
    return True


def _reopen(run: Run, item: DayRun, moment: datetime) -> bool:
    if run.status != RunStatus.ENDED:
        return False
    assert run.ended_at is not None
    if moment > run.ended_at + _undo_window():
        raise TransportConflict("It is too late to open this run again")
    started = run.started_at or min(item.reached.values(), default=None)
    transitions.move_run(run, "reopen" if started else "reopen_unstarted")
    run.started_at = started
    run.ended_at = None
    run.end_pressed_at = None
    return True


# --- Office -----------------------------------------------------------------


def _office_window(day: date) -> None:
    today = _today()
    if not today - timedelta(days=1) <= day <= today + ASSIGN_AHEAD:
        raise TransportConflict("Runs are changed for today and the next 14 days")


async def set_cancellation(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    payload: schemas.RunCancellationInput,
) -> schemas.OfficeRunView:
    """The router has checked ``transport.dispatch.manage``. Cancelling a
    cancelled run again changes nothing."""
    day = payload.serviceDate
    _office_window(day)
    await follow.hold_timetable(session)
    await _day_run(session, main, day, payload.tripId)
    run = await _locked_run(session, payload.tripId, day)
    if run.status != RunStatus.CANCELLED:
        if not transitions.move_run(run, "cancel"):
            raise TransportConflict("This run has ended")
        run.cancelled_at = now()
        run.cancelled_by = user.id
        run.cancel_reason = payload.reason
        await session.flush()
        logger.info("Bus run cancelled", extra={"run_id": run.id})
    item = await _day_run(session, main, day, payload.tripId)
    return (await _office_views(session, main, [item]))[0]


async def get_driver(main: AsyncSession, driver_id: uuid.UUID) -> User:
    driver = await main.get(User, driver_id)
    if (
        driver is None
        or not driver.is_active
        or not await has_effective_permission(
            session=main, user=driver, permission_key="transport.drive"
        )
    ):
        raise NotFoundError("Driver not found")
    return driver


async def _give_run(
    session: AsyncSession,
    user: User,
    driver: User,
    trip_id: int,
    day: date,
    bus_label: str | None,
) -> None:
    run = await _locked_run(session, trip_id, day)
    if run.status not in transitions.ASSIGNABLE:
        raise TransportConflict("This run has ended or is cancelled")
    run.driver_user_id = driver.id
    run.bus_label = bus_label
    run.assigned_by = user.id
    run.assigned_at = now()
    await session.flush()
    logger.info("Bus run driver assigned", extra={"run_id": run.id})


async def assign_run_driver(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    payload: schemas.RunDriverInput,
) -> schemas.OfficeRunView:
    """The router has checked ``transport.dispatch.manage``."""
    day = payload.serviceDate
    _office_window(day)
    await follow.hold_timetable(session)
    await _day_run(session, main, day, payload.tripId)
    driver = await get_driver(main, payload.driverUserId)
    await _give_run(session, user, driver, payload.tripId, day, payload.busLabel)
    item = await _day_run(session, main, day, payload.tripId)
    return (await _office_views(session, main, [item]))[0]


async def set_driver_series(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    payload: schemas.RunDriverSeriesInput,
) -> schemas.RunDriverSeries:
    """The router has checked ``transport.dispatch.manage``. A day the trip does
    not run, or whose run is over, is skipped and named."""
    _office_window(payload.fromDate)
    _office_window(payload.toDate)
    driver = await get_driver(main, payload.driverUserId)
    await follow.hold_timetable(session)
    result = schemas.RunDriverSeries(assigned=[], skipped=[])
    names = list(timetable_schemas.TransportWeekday)
    for offset in range((payload.toDate - payload.fromDate).days + 1):
        day = payload.fromDate + timedelta(days=offset)
        if payload.weekdays and names[day.weekday()] not in payload.weekdays:
            continue
        runs = await _day_runs(session, main, day)
        item = next((i for i in runs if i.trip.id == payload.tripId), None)
        if item is None:
            reason = "The trip does not run that day"
        elif item.status not in transitions.ASSIGNABLE:
            reason = "This run has ended or is cancelled"
        else:
            await _give_run(
                session, user, driver, payload.tripId, day, payload.busLabel
            )
            result.assigned.append(day)
            continue
        result.skipped.append(schemas.SkippedDay(serviceDate=day, reason=reason))
    return result


async def _refuse_stale_handler(
    main: AsyncSession, user: User, run: Run, payload: schemas.RunHandlerInput
) -> None:
    """Two people pressing together: the second is told, not let through."""
    if "seenHandlerUserId" not in payload.model_fields_set:
        return
    if run.handled_by in (payload.seenHandlerUserId, user.id):
        return
    if run.handled_by is None:
        raise TransportConflict("Nobody is dealing with this run any more")
    handler = await main.get(User, run.handled_by)
    name = (shown_names.name_of(handler) if handler else None) or "Somebody else"
    raise TransportConflict(f"{name} is dealing with this run now")


async def _department_names(
    main: AsyncSession, user_ids: list[uuid.UUID]
) -> dict[uuid.UUID, str]:
    rows = await main.execute(
        select(EmploymentRecord.user_id, Department.name)
        .join(Department, Department.id == EmploymentRecord.department_id)
        .where(
            EmploymentRecord.user_id.in_(user_ids),
            live_employment_clause(_today()),
        )
        .order_by(Department.name)
    )
    found: dict[uuid.UUID, list[str]] = defaultdict(list)
    for user_id, name in rows.tuples():
        found[user_id].append(name)
    return {user_id: ", ".join(names) for user_id, names in found.items()}


async def set_handler(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    payload: schemas.RunHandlerInput,
) -> schemas.OfficeRunView:
    """The router has checked ``transport.dispatch.manage``. Taking a run over
    from someone else is allowed; only your own name can be taken off."""
    day = payload.serviceDate
    _office_window(day)
    await follow.hold_timetable(session)
    await _day_run(session, main, day, payload.tripId)
    run = await _locked_run(session, payload.tripId, day)
    await _refuse_stale_handler(main, user, run, payload)
    if payload.handling:
        if run.handled_by != user.id:
            run.handled_by = user.id
            run.handled_at = now()
    elif run.handled_by == user.id:
        run.handled_by = None
        run.handled_at = None
    await session.flush()
    item = await _day_run(session, main, day, payload.tripId)
    return (await _office_views(session, main, [item]))[0]


async def list_drivers(main: AsyncSession) -> schemas.DriverList:
    """The router has checked ``transport.view``. Holders of the driver role;
    the staff bus has no organisation of its own."""
    moment = utc_now()
    linked = (
        select(UserRoleLink.user_id)
        .join(Role, Role.id == UserRoleLink.role_id)
        .where(Role.name == DRIVER_ROLE)
    )
    assigned = (
        select(UserRoleAssignment.user_id)
        .join(Role, Role.id == UserRoleAssignment.role_id)
        .where(
            Role.name == DRIVER_ROLE,
            UserRoleAssignment.effective_from <= moment,
            UserRoleAssignment.effective_to.is_(None)
            | (UserRoleAssignment.effective_to > moment),
            assignment_in_effect_clause(),
        )
    )
    people = await main.scalars(
        select(User)
        .where(User.is_active, User.id.in_(linked) | User.id.in_(assigned))
        .order_by(User.first_name, User.last_name, User.id)
        .limit(500)
    )
    found = people.all()
    departments = await _department_names(main, [person.id for person in found])
    drivers = []
    for person in found:
        # The same test as an assignment, so the list never offers a refusal.
        if await has_effective_permission(
            session=main, user=person, permission_key="transport.drive"
        ):
            drivers.append(
                schemas.DriverOption(
                    userId=person.id,
                    name=shown_names.name_of(person),
                    departmentName=departments.get(person.id),
                )
            )
    return schemas.DriverList(drivers=drivers)


def _standing(item: DayRun) -> schemas.RunStanding:
    if item.status is not RunStatus.SCHEDULED:
        return schemas.RunStanding(item.status.value)
    if now() > item.last_time:
        return schemas.RunStanding.MISSED
    if now() >= item.departs + _late_after():
        return schemas.RunStanding.LATE
    return schemas.RunStanding.SCHEDULED


async def _office_views(
    session: AsyncSession, main: AsyncSession, items: list[DayRun]
) -> list[schemas.OfficeRunView]:
    run_ids = [item.run.id for item in items if item.run]
    counts = dict(
        (
            await session.execute(
                select(CheckIn.run_id, func.count())
                .where(CheckIn.run_id.in_(run_ids))
                .group_by(CheckIn.run_id)
            )
        )
        .tuples()
        .all()
    )
    person_ids: set[uuid.UUID] = {
        person
        for item in items
        if item.run
        for person in (item.run.driver_user_id, item.run.handled_by)
        if person
    }
    names = await shown_names.names_of(main, person_ids)
    views = []
    for item in items:
        run = item.run
        driver_id = run.driver_user_id if run else None
        handler_id = run.handled_by if run else None
        # A start sent late by a phone without signal is not a late start.
        started = (run.start_pressed_at or run.started_at) if run else None
        views.append(
            schemas.OfficeRunView(
                **_view(item).model_dump(exclude={"stops"}),
                stops=_view(item).stops,
                standing=_standing(item),
                startedLate=started is not None
                and started >= item.departs + _late_after(),
                driverUserId=driver_id,
                driverName=names.get(driver_id) if driver_id else None,
                checkIns=counts.get(run.id, 0) if run else 0,
                handlerUserId=handler_id,
                handlerName=names.get(handler_id) if handler_id else None,
                handledAt=run.handled_at if run else None,
            )
        )
    return views


async def _lost_assignments(
    session: AsyncSession, main: AsyncSession, day: date, shown: list[DayRun]
) -> list[timetable_schemas.LostAssignment]:
    """Drivers of a run of ``day`` that the timetable in force does not have, and
    cancelled runs that several of its buses fit."""
    here = {item.run.id for item in shown if item.run}
    rows = await session.execute(
        select(Run, TimetableTrip)
        .join(TimetableTrip, TimetableTrip.id == Run.trip_id)
        .where(
            Run.service_date == day,
            Run.status == RunStatus.SCHEDULED,
            Run.driver_user_id.is_not(None),
        )
    )
    lost = [
        follow.lost_run(run, trip) for run, trip in rows.tuples() if run.id not in here
    ]
    lost += [
        follow.lost_run(item.run, item.trip)
        for item in shown
        if item.run and item.in_doubt and item.day == day
    ]
    return await follow.lost_views(session, main, lost)


async def list_run_board(
    session: AsyncSession, main: AsyncSession, day: date | None
) -> schemas.RunBoard:
    """The router has checked ``transport.view``."""
    today = _today()
    items = (
        await _current_runs(session, main)
        if day in (None, today)
        else await _day_runs(session, main, day)
    )
    return schemas.RunBoard(
        day=day or today,
        checkedAt=now(),
        runs=await _office_views(session, main, items),
        lostAssignments=await _lost_assignments(session, main, day or today, items),
    )


# --- Rider ------------------------------------------------------------------


def _next_call(item: DayRun, stop_id: int) -> schemas.NextBus | None:
    """This run's next call at the stop, if it may still come. Only planned
    times and marked ones: no arrival is estimated."""
    if item.status in (RunStatus.ENDED, RunStatus.CANCELLED):
        return None
    under_way = item.status is RunStatus.UNDER_WAY
    if now() > item.last_time + (OPEN_AFTER if under_way else timedelta()):
        return None
    last = max(item.reached, default=0)
    last_name = None
    minutes_late = None
    before = 0
    for index, (stop, name, scheduled) in enumerate(item.calls()):
        approximate = stop.departure_seconds is None or not stop.timepoint
        if stop.stop_sequence == last:
            last_name = name
            seen = item.shown(last)
            assert seen is not None
            if scheduled and (stop.departure_seconds is not None or index == 0):
                minutes_late = _minutes(seen - scheduled)
        if stop.stop_sequence <= last:
            continue
        if stop.stop_id != stop_id:
            before += 1
            continue
        overdue = now() - item.departs
        return schemas.NextBus(
            tripId=item.trip.id,
            serviceDate=item.day,
            routeNumber=item.route.number,
            routeName=item.route.name,
            direction=item.trip.direction,
            shiftName=item.shift_name,
            busLabel=item.run.bus_label if item.run else None,
            basis=schemas.NextBusBasis.LAST_MARKED_STOP
            if last
            else schemas.NextBusBasis.TIMETABLE,
            scheduledAt=scheduled,
            timeApproximate=approximate,
            departsAt=item.departs,
            timetableStatus=item.trip.status,
            underWay=under_way,
            minutesLateToStart=_minutes(overdue)
            if not under_way and overdue >= timedelta(minutes=1)
            else None,
            lastStopName=last_name,
            lastStopReachedAt=item.shown(last),
            lastStopReportedLate=item.reported_late(last),
            minutesLateAtLastStop=minutes_late,
            stopsBefore=before,
        )
    return None


def _just_called(item: DayRun, stop_id: int) -> schemas.NextBus | None:
    """This run, when the driver marked the rider's boarding stop a short time ago:
    the own stop to work, the first stop home."""
    calls = list(item.calls())
    mine = next(
        (i for i, (stop, _, _) in enumerate(calls) if stop.stop_id == stop_id), None
    )
    if mine is None or item.status is RunStatus.CANCELLED:
        return None
    home = item.trip.direction == TransportDirection.OUTBOUND
    if home and mine == 0:
        return None
    boarding, name, planned = calls[0 if home else mine]
    seen = item.shown(boarding.stop_sequence)
    if seen is None or now() > seen + CALLED_OPEN:
        return None
    own_stop, _, scheduled = calls[mine]
    return schemas.NextBus(
        tripId=item.trip.id,
        serviceDate=item.day,
        routeNumber=item.route.number,
        routeName=item.route.name,
        direction=item.trip.direction,
        shiftName=item.shift_name,
        busLabel=item.run.bus_label if item.run else None,
        basis=schemas.NextBusBasis.LAST_MARKED_STOP,
        scheduledAt=scheduled,
        timeApproximate=own_stop.departure_seconds is None or not own_stop.timepoint,
        departsAt=item.departs,
        timetableStatus=item.trip.status,
        underWay=item.status is RunStatus.UNDER_WAY,
        minutesLateToStart=None,
        lastStopName=name,
        lastStopReachedAt=seen,
        lastStopReportedLate=item.reported_late(boarding.stop_sequence),
        minutesLateAtLastStop=_minutes(seen - planned)
        if planned and (boarding.departure_seconds is not None or home)
        else None,
        stopsBefore=max(mine - 1, 0) if home else 0,
    )


def _calls(items: list[DayRun], stop_id: int) -> list[schemas.NextBus]:
    """In the order people get on: at the stop to work, at the airport home."""

    def boards(bus: schemas.NextBus) -> datetime:
        home = bus.direction == TransportDirection.OUTBOUND
        return bus.departsAt if home else bus.scheduledAt or bus.departsAt

    found = (_next_call(item, stop_id) for item in items)
    return sorted((bus for bus in found if bus), key=boards)


def _cancelled_calls(items: list[DayRun], stop_id: int) -> list[schemas.CancelledBus]:
    found = []
    for item in items:
        run = item.run
        if run is None or item.status is not RunStatus.CANCELLED:
            continue
        # Cancelled on the road it keeps its own stops, but people wait where the
        # timetable in force has it call.
        if now() > item.cancellation_end:
            continue
        as_read = [bus for bus in (item.in_force(), item) if bus]
        for stop, _, scheduled in chain.from_iterable(bus.calls() for bus in as_read):
            if stop.stop_id == stop_id:
                found.append(
                    schemas.CancelledBus(
                        runId=run.id,
                        tripId=item.trip.id,
                        serviceDate=item.day,
                        routeNumber=item.route.number,
                        routeName=item.route.name,
                        direction=item.trip.direction,
                        shiftName=item.shift_name,
                        scheduledAt=scheduled,
                        departsAt=item.departs,
                        reason=run.cancel_reason or "",
                    )
                )
                break
    return found


async def list_next_buses(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    stop_id: int,
    direction: TransportDirection | None = None,
) -> schemas.NextBusBoard:
    require_permission(current_user=user, permission_key="transport.ride")
    stop = await session.get(Stop, stop_id)
    if stop is None:
        raise NotFoundError("Stop not found")

    def towards(items: list[DayRun]) -> list[DayRun]:
        return [i for i in items if direction in (None, i.trip.direction)]

    current = towards(await _current_runs(session, main))
    buses = _calls(current, stop_id)[:BUSES_NAMED]
    tomorrow = None
    # With room left the answer looks at tomorrow too, so the phone knows that
    # no first bus means none runs, not that nobody looked.
    if len(buses) < BUSES_NAMED:
        later = await _day_runs(session, main, _today() + timedelta(days=1))
        tomorrow = next(iter(_calls(towards(later), stop_id)), None)
    return schemas.NextBusBoard(
        stopId=stop.id,
        stopName=stop.name,
        checkedAt=now(),
        publicHoliday=await public_holidays.is_holiday(main, _today()),
        publicHolidayTomorrow=await public_holidays.is_holiday(
            main, _today() + timedelta(days=1)
        ),
        officePhone=transport_settings.OFFICE_PHONE,
        buses=buses,
        cancelled=_cancelled_calls(current, stop_id),
        justCalled=[bus for item in current if (bus := _just_called(item, stop_id))],
        firstBusTomorrow=tomorrow,
        message=None
        if buses
        else "No bus is known for this stop for the rest of today.",
    )


async def lock_rider(main: AsyncSession, user: User) -> None:
    """For a write of the rider's own data: wait for a deletion of the account that is
    running, and refuse when it went through. One write of a person at a time, until
    the request ends, which is after the bus database committed."""
    await grants.lock_user(main, user.id)


async def add_check_in(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    payload: schemas.CheckInInput,
) -> schemas.CheckInView:
    """Record that the rider boarded. Repeating it answers the first check-in, and
    one that was taken back stays so."""
    require_permission(current_user=user, permission_key="transport.ride")
    await lock_rider(main, user)
    await follow.hold_timetable(session)
    item = await _day_run(session, main, payload.serviceDate, payload.tripId)
    if payload.stopId not in {stop.stop_id for stop, _ in item.stops}:
        raise NotFoundError("That stop is not on this run")
    if item.status is RunStatus.CANCELLED:
        raise TransportConflict("This bus is cancelled")
    boarding = item.departs - CHECK_IN_BEFORE <= now() <= item.last_time + OPEN_AFTER
    if not boarding and not (
        item.status is RunStatus.UNDER_WAY and payload.serviceDate == _today()
    ):
        raise TransportConflict("This bus is not boarding now")
    run = await _locked_run(session, payload.tripId, payload.serviceDate)
    if run.status == RunStatus.CANCELLED:
        raise TransportConflict("This bus is cancelled")
    if payload.pressedAt and await session.scalar(
        select(CheckInUndo.undone_at).where(
            CheckInUndo.rider_user_id == user.id,
            CheckInUndo.pressed_at == payload.pressedAt,
        )
    ):
        raise TransportConflict("This check-in was taken back")
    made = insert(CheckIn).values(
        run_id=run.id,
        rider_user_id=user.id,
        stop_id=payload.stopId,
        checked_in_at=now(),
        pressed_at=payload.pressedAt,
    )
    await session.execute(
        made.on_conflict_do_update(
            index_elements=["run_id", "rider_user_id"],
            # The newest press names it: an undo of an older one leaves it.
            set_={
                "pressed_at": func.greatest(
                    CheckIn.pressed_at, made.excluded.pressed_at
                )
            },
        )
    )
    row = await session.get(CheckIn, (run.id, user.id))
    assert row is not None
    return schemas.CheckInView(
        runId=run.id,
        tripId=payload.tripId,
        serviceDate=payload.serviceDate,
        stopId=row.stop_id,
        checkedInAt=row.checked_in_at,
        undoUntil=row.checked_in_at + _undo_window(),
    )


async def _keep_undo(
    session: AsyncSession, rider_id: uuid.UUID, pressed: datetime
) -> None:
    """Remember which check-in was taken back, for as long as it could still arrive."""
    await session.execute(
        delete(CheckInUndo).where(
            CheckInUndo.rider_user_id == rider_id,
            CheckInUndo.undone_at < now() - UNDO_KEPT,
        )
    )
    await session.execute(
        insert(CheckInUndo)
        .values(rider_user_id=rider_id, pressed_at=pressed, undone_at=now())
        .on_conflict_do_nothing(index_elements=["rider_user_id", "pressed_at"])
    )


async def _is_same_bus(
    session: AsyncSession,
    named: TimetableTrip,
    trip: TimetableTrip,
    check_in: CheckIn,
    pressed: datetime | None,
    day: date,
) -> bool:
    """Whether ``trip`` is the bus of ``named`` in a later timetable. Of buses that
    leave together the press tells which one; without it, the timetables between the
    two do. When those leave a doubt, the undo is refused."""
    if trip.version_id == named.version_id or follow.slot(trip) != follow.slot(named):
        return False
    if pressed is not None and check_in.pressed_at == pressed:
        return True
    ways = await follow.followed(session, named.version_id, trip.version_id, day)
    bus = ways.get(named.id)
    if bus is None and pressed is None:
        raise TransportConflict("It is not certain which bus this check-in was for")
    return bus == trip.id


async def set_check_in_off(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    payload: schemas.CheckInUndoInput,
) -> schemas.CheckInUndoView:
    """Take the rider's own check-in back, for a short time. The row is deleted.
    The phone may still name the bus by its trip in an earlier timetable; another
    trip of the same timetable is another bus. An undo that names its check-in
    leaves a newer one alone, and that check-in is refused if it arrives again."""
    require_permission(current_user=user, permission_key="transport.ride")
    await lock_rider(main, user)
    named = await session.get(TimetableTrip, payload.tripId)
    rows = await session.execute(
        select(CheckIn, TimetableTrip)
        .join(Run, Run.id == CheckIn.run_id)
        .join(TimetableTrip, TimetableTrip.id == Run.trip_id)
        .where(
            Run.service_date == payload.serviceDate,
            CheckIn.rider_user_id == user.id,
        )
        .with_for_update(of=CheckIn)
    )
    mine = rows.tuples().all() if named is not None else []
    pressed = payload.pressedAt
    found = [check_in for check_in, trip in mine if trip.id == payload.tripId]
    if named is not None and not found:
        found = [
            check_in
            for check_in, trip in mine
            if await _is_same_bus(
                session, named, trip, check_in, pressed, payload.serviceDate
            )
        ]
    if pressed is not None:
        # A row without a time came from an app that did not send one.
        found = [row for row in found if row.pressed_at in (None, pressed)]
    if len(found) > 1:
        raise TransportConflict("Two buses fit this check-in")
    row = found[0] if found else None
    if row is not None:
        if now() > row.checked_in_at + _undo_window():
            raise TransportConflict("It is too late to remove this check-in")
        await session.delete(row)
        await session.flush()
    if pressed is not None:
        await _keep_undo(session, user.id, pressed)
    return schemas.CheckInUndoView(
        tripId=payload.tripId,
        serviceDate=payload.serviceDate,
        removed=row is not None,
    )
