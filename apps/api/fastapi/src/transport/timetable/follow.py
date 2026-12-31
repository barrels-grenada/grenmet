"""A new timetable takes the runs that already have a row with it.

A run points at one version's trip. When a version is published, the runs of the
days it is in force for that have not started, and the cancelled ones, go to the
same bus in the new version: riders, the driver and the office then read one set of
stop times. A run that is due, under way or ended keeps the trip it was driven on, and
so does one that was cancelled after it had started.

Buses that leave together are told apart by their stops. When that leaves a doubt,
nothing moves and the office is told. A run that one timetable dropped stays dropped:
a later timetable with such a bus does not bring its old driver back.
"""

from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.transport.models import (
    Route,
    Run,
    RunStatus,
    TimetableStopTime,
    TimetableTrip,
    TimetableVersion,
    TimetableVersionStatus,
    TransportDirection,
)
from src.utils.timezones import GRENADA

from . import schemas


@dataclass(frozen=True)
class LostRun:
    """A driver had this run, or the office cancelled it, and it could not go to one
    bus of the new timetable."""

    run_id: int
    cancelled: bool
    driver_user_id: UUID | None
    service_date: date
    route_id: int
    direction: TransportDirection
    departs_at: datetime


def departs_at(trip: TimetableTrip, day: date) -> datetime:
    midnight = datetime.combine(day, time(), tzinfo=GRENADA)
    return midnight + timedelta(seconds=trip.depart_seconds)


def lost_run(run: Run, trip: TimetableTrip) -> LostRun:
    return LostRun(
        run_id=run.id,
        cancelled=run.status == RunStatus.CANCELLED,
        driver_user_id=run.driver_user_id,
        service_date=run.service_date,
        route_id=trip.route_id,
        direction=trip.direction,
        departs_at=departs_at(trip, run.service_date),
    )


async def hold_timetable(session: AsyncSession, *, publishing: bool = False) -> None:
    """Until the commit: no timetable comes out between reading a day's trips and
    writing on one of them. A publish waits for such writes, and they wait for it.
    Read the trips after this, so that they are those of the timetable in force."""
    lock = (
        func.pg_advisory_xact_lock if publishing else func.pg_advisory_xact_lock_shared
    )
    await session.execute(select(lock(func.hashtext("transport-timetable"))))


async def lost_views(
    session: AsyncSession, main: AsyncSession, lost: list[LostRun]
) -> list[schemas.LostAssignment]:
    if not lost:
        return []
    names = await shown_names.names_of(
        main, {run.driver_user_id for run in lost if run.driver_user_id}
    )
    routes = {route.id: route for route in await session.scalars(select(Route))}
    return [
        schemas.LostAssignment(
            serviceDate=run.service_date,
            routeNumber=routes[run.route_id].number,
            routeName=routes[run.route_id].name,
            direction=run.direction,
            departsAt=run.departs_at,
            cancelled=run.cancelled,
            driverUserId=run.driver_user_id,
            driverName=names.get(run.driver_user_id) if run.driver_user_id else None,
        )
        for run in sorted(lost, key=lambda run: (run.departs_at, run.run_id))
    ]


async def was_due_when_dropped(
    session: AsyncSession, run: Run, trip: TimetableTrip
) -> bool:
    """For a run whose trip is not in the timetable in force: whether it was due when
    the first newer timetable for its day was published. Its driver may have started
    it without signal. A run dropped before that is lost, and stays lost."""
    own = await session.get_one(TimetableVersion, trip.version_id)
    dropped_at = await session.scalar(
        select(func.min(TimetableVersion.published_at)).where(
            TimetableVersion.status == TimetableVersionStatus.PUBLISHED,
            TimetableVersion.effective_date <= run.service_date,
            TimetableVersion.effective_date >= own.effective_date,
            TimetableVersion.published_at > own.published_at,
        )
    )
    return dropped_at is not None and departs_at(trip, run.service_date) <= dropped_at


Slot = tuple[object, ...]


def slot(trip: TimetableTrip) -> Slot:
    """Buses of one slot leave together, for the same people. Usually there is one."""
    return (
        trip.route_id,
        trip.shift_id,
        trip.direction,
        trip.service_calendar_id,
        trip.depart_seconds,
    )


@dataclass(frozen=True)
class SameBuses:
    """The buses of one version found again in another."""

    pairs: dict[int, int]
    #: The slots the other version still has, for a bus that is not in ``pairs``.
    slots: frozenset[Slot]


async def same_buses(session: AsyncSession, old_id: int, new_id: int) -> SameBuses:
    """Which trip of ``new_id`` is the same bus as a trip of ``old_id``. In a slot,
    trips with the same stops belong together; after that, one left on each side is one
    bus with corrected stops. Everything else is in doubt and not in the answer."""
    calls: dict[int, list[int]] = defaultdict(list)
    for trip_id, stop_id in (
        await session.execute(
            select(TimetableStopTime.trip_id, TimetableStopTime.stop_id)
            .join(TimetableTrip, TimetableTrip.id == TimetableStopTime.trip_id)
            .where(TimetableTrip.version_id.in_([old_id, new_id]))
            .order_by(TimetableStopTime.trip_id, TimetableStopTime.stop_sequence)
        )
    ).tuples():
        calls[trip_id].append(stop_id)
    # slot -> the stops -> the trips, for each version
    old: dict[Slot, dict[tuple[int, ...], list[int]]] = defaultdict(
        lambda: defaultdict(list)
    )
    new: dict[Slot, dict[tuple[int, ...], list[int]]] = defaultdict(
        lambda: defaultdict(list)
    )
    for trip in await session.scalars(
        select(TimetableTrip)
        .where(TimetableTrip.version_id.in_([old_id, new_id]))
        .order_by(TimetableTrip.id)
    ):
        side = old if trip.version_id == old_id else new
        side[slot(trip)][tuple(calls[trip.id])].append(trip.id)
    pairs: dict[int, int] = {}
    for place, before in old.items():
        after = new.get(place, {})
        left_old: list[int] = []
        left_new = [
            trip_id
            for stops, trip_ids in after.items()
            if stops not in before
            for trip_id in trip_ids
        ]
        for stops, trip_ids in before.items():
            same = after.get(stops, [])
            # Buses with one stop list are alike, so their order may decide, as long
            # as none of them went.
            if len(same) >= len(trip_ids):
                pairs.update(zip(trip_ids, same, strict=False))
            else:
                left_old += trip_ids
                left_new += same
        if len(left_old) == len(left_new) == 1:
            pairs[left_old[0]] = left_new[0]
    return SameBuses(pairs=pairs, slots=frozenset(new))


async def followed(
    session: AsyncSession, old_id: int, new_id: int, day: date
) -> dict[int, int]:
    """Which trip of ``new_id`` is the same bus as a trip of ``old_id``, by the way
    the runs of ``day`` went: from one timetable to the next. Only the first and the
    last side by side could name another bus. A bus that was gone or in doubt on that
    way is not in the answer."""
    old = await session.get_one(TimetableVersion, old_id)
    if old.published_at is None or old.effective_date is None:
        # A draft has no runs.
        return {}
    later = await session.execute(
        select(TimetableVersion.id, TimetableVersion.effective_date)
        .where(
            TimetableVersion.status == TimetableVersionStatus.PUBLISHED,
            TimetableVersion.effective_date <= day,
            TimetableVersion.published_at > old.published_at,
        )
        .order_by(TimetableVersion.published_at)
    )
    current, since = old_id, old.effective_date
    pairs: dict[int, int] | None = None
    for version_id, effective in later.tuples().all():
        if effective is None or effective < since:
            # Another one was in force on that day already, and stayed so.
            continue
        step = (await same_buses(session, current, version_id)).pairs
        pairs = (
            step
            if pairs is None
            else {bus: step[now] for bus, now in pairs.items() if now in step}
        )
        current, since = version_id, effective
        if current == new_id:
            return pairs
    return {}


async def _version_before(
    session: AsyncSession, version_id: int
) -> Callable[[date], int | None]:
    """The version that was in force on a day until ``version_id`` was published."""
    others = (
        (
            await session.execute(
                select(TimetableVersion.id, TimetableVersion.effective_date)
                .where(
                    TimetableVersion.status == TimetableVersionStatus.PUBLISHED,
                    TimetableVersion.id != version_id,
                )
                .order_by(
                    TimetableVersion.effective_date.desc(),
                    TimetableVersion.published_at.desc(),
                )
            )
        )
        .tuples()
        .all()
    )

    def on(day: date) -> int | None:
        return next(
            (other for other, since in others if since is not None and since <= day),
            None,
        )

    return on


async def take_runs_along(
    session: AsyncSession, version_id: int, effective: date, moment: datetime
) -> list[LostRun]:
    """Move the runs, and answer what the office must know: the driver's runs that
    have no bus any more, and the cancelled ones whose bus is in doubt. Runs in the
    transaction that publishes ``version_id``; the caller commits."""
    until = await session.scalar(
        select(func.min(TimetableVersion.effective_date)).where(
            TimetableVersion.status == TimetableVersionStatus.PUBLISHED,
            TimetableVersion.effective_date > effective,
        )
    )
    in_force = [Run.service_date >= effective]
    if until is not None:
        in_force.append(Run.service_date < until)
    before = await _version_before(session, version_id)
    rows = await session.execute(
        select(Run, TimetableTrip)
        .join(TimetableTrip, TimetableTrip.id == Run.trip_id)
        .where(
            *in_force,
            Run.status.in_([RunStatus.SCHEDULED, RunStatus.CANCELLED]),
            TimetableTrip.version_id != version_id,
        )
        .order_by(Run.service_date, Run.trip_id)
        .with_for_update(of=Run)
    )
    found: dict[int, SameBuses] = {}
    followed_to_previous: dict[tuple[int, int, date], dict[int, int]] = {}
    lost: list[LostRun] = []
    for run, trip in rows.tuples():
        due = departs_at(trip, run.service_date) <= moment
        if run.status == RunStatus.SCHEDULED and due:
            # It may be on the road with a phone without signal.
            continue
        previous = before(run.service_date)
        if previous is None:
            continue
        previous_trip_id = trip.id
        if trip.version_id != previous:
            if run.status != RunStatus.CANCELLED or run.started_at is None:
                # Other old rows were already left behind.
                continue
            # A driven cancellation keeps its original trip even when the run
            # stood in for a bus in the previous timetable.
            key = (trip.version_id, previous, run.service_date)
            if key not in followed_to_previous:
                followed_to_previous[key] = await followed(session, *key)
            matched_trip_id = followed_to_previous[key].get(trip.id)
            if matched_trip_id is None:
                # This run was already missing or unclear.
                continue
            previous_trip_id = matched_trip_id
        if previous not in found:
            found[previous] = await same_buses(session, previous, version_id)
        same = found[previous]
        if previous_trip_id in same.pairs:
            # Its marks belong to the stops it was driven on, so a run that was
            # cancelled on the road stands in for the new trip instead.
            if run.started_at is None:
                run.trip_id = same.pairs[previous_trip_id]
        elif run.status == RunStatus.CANCELLED:
            # Without such a bus there is nothing left to cancel.
            if slot(trip) in same.slots:
                lost.append(lost_run(run, trip))
        elif run.driver_user_id is not None:
            lost.append(lost_run(run, trip))
    await session.flush()
    return lost
