"""A new timetable takes the runs that already have a row with it.

A run points at one version's trip. When a version is published, the runs of the
days it is in force for that have not started, and the cancelled ones, go to the
same bus in the new version: riders, the driver and the office then read one set of
stop times. A run that is due, under way or ended keeps the trip it was driven on.
"""

from collections import defaultdict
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
    TimetableTrip,
    TimetableVersion,
    TimetableVersionStatus,
    TransportDirection,
)
from src.utils.timezones import GRENADA

from . import schemas


@dataclass(frozen=True)
class LostRun:
    """A driver had this run, and the new timetable has no such bus."""

    run_id: int
    driver_user_id: UUID
    service_date: date
    route_id: int
    direction: TransportDirection
    departs_at: datetime


def departs_at(trip: TimetableTrip, day: date) -> datetime:
    midnight = datetime.combine(day, time(), tzinfo=GRENADA)
    return midnight + timedelta(seconds=trip.depart_seconds)


def lost_run(run: Run, trip: TimetableTrip) -> LostRun:
    assert run.driver_user_id is not None
    return LostRun(
        run_id=run.id,
        driver_user_id=run.driver_user_id,
        service_date=run.service_date,
        route_id=trip.route_id,
        direction=trip.direction,
        departs_at=departs_at(trip, run.service_date),
    )


async def lost_views(
    session: AsyncSession, main: AsyncSession, lost: list[LostRun]
) -> list[schemas.LostAssignment]:
    if not lost:
        return []
    names = await shown_names.names_of(main, {run.driver_user_id for run in lost})
    routes = {route.id: route for route in await session.scalars(select(Route))}
    return [
        schemas.LostAssignment(
            serviceDate=run.service_date,
            routeNumber=routes[run.route_id].number,
            routeName=routes[run.route_id].name,
            direction=run.direction,
            departsAt=run.departs_at,
            driverUserId=run.driver_user_id,
            driverName=names.get(run.driver_user_id),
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


def slot(trip: TimetableTrip) -> tuple[object, ...]:
    """What makes two versions' trips the same bus."""
    return (
        trip.route_id,
        trip.shift_id,
        trip.direction,
        trip.service_calendar_id,
        trip.depart_seconds,
    )


async def take_runs_along(
    session: AsyncSession, version_id: int, effective: date, moment: datetime
) -> list[LostRun]:
    """Move the runs, and answer the driver's runs that have no bus any more. Runs
    in the transaction that publishes ``version_id``; the caller commits."""
    until = await session.scalar(
        select(func.min(TimetableVersion.effective_date)).where(
            TimetableVersion.status == TimetableVersionStatus.PUBLISHED,
            TimetableVersion.effective_date > effective,
        )
    )
    trips: dict[tuple[object, ...], list[int]] = defaultdict(list)
    for trip in await session.scalars(
        select(TimetableTrip)
        .where(TimetableTrip.version_id == version_id)
        .order_by(TimetableTrip.id)
    ):
        trips[slot(trip)].append(trip.id)
    in_force = [Run.service_date >= effective]
    if until is not None:
        in_force.append(Run.service_date < until)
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
    # Two buses may share a slot; each run gets its own.
    used: dict[tuple[date, tuple[object, ...]], int] = defaultdict(int)
    lost: list[LostRun] = []
    for run, trip in rows.tuples():
        due = departs_at(trip, run.service_date) <= moment
        if run.status == RunStatus.SCHEDULED and due:
            # It may be on the road with a phone without signal.
            continue
        same = trips.get(slot(trip), [])
        place = (run.service_date, slot(trip))
        if used[place] < len(same):
            run.trip_id = same[used[place]]
            used[place] += 1
        elif run.status == RunStatus.SCHEDULED and run.driver_user_id is not None:
            lost.append(lost_run(run, trip))
    await session.flush()
    return lost
