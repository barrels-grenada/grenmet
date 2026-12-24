"""Riders' stops: which there are, all times at one, and the one saved.

Everything here reads the timetable published for today, not the day's runs.
"""

from collections import defaultdict

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.auth.policy import require_permission
from src.exceptions import NotFoundError
from src.transport.models import (
    RiderStop,
    Route,
    ServiceCalendar,
    Shift,
    Stop,
    TimetableStopTime,
    TimetableTrip,
    TransportDirection,
)
from src.transport.timetable import schemas as timetable_schemas
from src.transport.timetable import service as timetable

from . import schemas, service


async def _version(session: AsyncSession) -> int | None:
    return await timetable.version_id_on(session, service.now().date())


async def list_stops(session: AsyncSession, user: User) -> schemas.RiderStopList:
    require_permission(current_user=user, permission_key="transport.ride")
    rows = await session.execute(
        select(Stop.id, Stop.name, Stop.landmark, TimetableTrip.direction)
        .join(TimetableStopTime, TimetableStopTime.stop_id == Stop.id)
        .join(TimetableTrip, TimetableTrip.id == TimetableStopTime.trip_id)
        .where(TimetableTrip.version_id == await _version(session))
        .distinct()
        .order_by(Stop.name, Stop.id, TimetableTrip.direction)
    )
    found: dict[int, schemas.RiderStopOption] = {}
    for stop_id, name, landmark, direction in rows.tuples():
        option = found.setdefault(
            stop_id,
            schemas.RiderStopOption(
                stopId=stop_id, stopName=name, landmark=landmark, directions=[]
            ),
        )
        option.directions.append(direction)
    return schemas.RiderStopList(stops=list(found.values()))


def _saved(row: RiderStop | None, name: str | None) -> schemas.SavedStop:
    return schemas.SavedStop(
        stopId=row.stop_id if row else None,
        stopName=name,
        direction=row.direction if row else None,
    )


async def get_saved_stop(session: AsyncSession, user: User) -> schemas.SavedStop:
    require_permission(current_user=user, permission_key="transport.ride")
    row = await session.get(RiderStop, user.id)
    stop = await session.get(Stop, row.stop_id) if row else None
    return _saved(row, stop.name if stop else None)


async def _served(
    session: AsyncSession, stop_id: int, direction: TransportDirection
) -> bool:
    return bool(
        await session.scalar(
            select(TimetableStopTime.trip_id)
            .join(TimetableTrip, TimetableTrip.id == TimetableStopTime.trip_id)
            .where(
                TimetableTrip.version_id == await _version(session),
                TimetableTrip.direction == direction,
                TimetableStopTime.stop_id == stop_id,
            )
            .limit(1)
        )
    )


async def set_saved_stop(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    payload: schemas.SavedStopInput,
) -> schemas.SavedStop:
    require_permission(current_user=user, permission_key="transport.ride")
    if payload.stopId is None or payload.direction is None:
        row = await session.get(RiderStop, user.id)
        if row is not None:
            await session.delete(row)
            await session.flush()
        return _saved(None, None)
    stop = await session.get(Stop, payload.stopId)
    if stop is None or not await _served(session, stop.id, payload.direction):
        raise NotFoundError("No bus calls at that stop in that direction")
    await service.lock_rider(main, user)
    values = {
        "stop_id": stop.id,
        "direction": payload.direction,
        "saved_at": service.now(),
    }
    await session.execute(
        insert(RiderStop)
        .values(rider_user_id=user.id, **values)
        .on_conflict_do_update(index_elements=["rider_user_id"], set_=values)
    )
    return schemas.SavedStop(
        stopId=stop.id, stopName=stop.name, direction=payload.direction
    )


async def get_stop_timetable(
    session: AsyncSession,
    user: User,
    stop_id: int,
    direction: TransportDirection | None,
) -> schemas.StopTimetable:
    require_permission(current_user=user, permission_key="transport.ride")
    stop = await session.get(Stop, stop_id)
    if stop is None:
        raise NotFoundError("Stop not found")
    calls = select(TimetableStopTime.trip_id).where(
        TimetableStopTime.stop_id == stop_id
    )
    query = (
        select(TimetableTrip, Route, Shift.name)
        .join(Route, Route.id == TimetableTrip.route_id)
        .join(Shift, Shift.id == TimetableTrip.shift_id)
        .where(
            TimetableTrip.version_id == await _version(session),
            TimetableTrip.id.in_(calls),
        )
    )
    if direction is not None:
        query = query.where(TimetableTrip.direction == direction)
    trips = (await session.execute(query)).tuples().all()

    stop_times: dict[int, list[tuple[TimetableStopTime, str]]] = defaultdict(list)
    for stop_time, name in (
        await session.execute(
            select(TimetableStopTime, Stop.name)
            .join(Stop, Stop.id == TimetableStopTime.stop_id)
            .where(TimetableStopTime.trip_id.in_([trip.id for trip, _, _ in trips]))
            .order_by(TimetableStopTime.stop_sequence)
        )
    ).tuples():
        stop_times[stop_time.trip_id].append((stop_time, name))

    times: dict[int, list[tuple[int, schemas.StopTime]]] = defaultdict(list)
    for trip, route, shift_name in trips:
        departs = timetable.to_hhmm(trip.depart_seconds)
        assert departs is not None
        rows = [stop_time for stop_time, _ in stop_times[trip.id]]
        for stop_time, planned in zip(
            rows, service.planned_seconds(trip, rows), strict=True
        ):
            if stop_time.stop_id != stop_id:
                continue
            times[trip.service_calendar_id].append(
                (
                    trip.depart_seconds if planned is None else planned,
                    schemas.StopTime(
                        time=timetable.to_hhmm(planned),
                        departs=departs,
                        timeApproximate=stop_time.departure_seconds is None
                        or not stop_time.timepoint,
                        routeNumber=route.number,
                        routeName=route.name,
                        direction=trip.direction,
                        shiftName=shift_name,
                        towards=stop_times[trip.id][-1][1],
                        timetableStatus=trip.status,
                    ),
                )
            )
            break

    calendars = await session.scalars(
        select(ServiceCalendar)
        .where(ServiceCalendar.id.in_(list(times)))
        .order_by(ServiceCalendar.sort_order, ServiceCalendar.id)
    )
    return schemas.StopTimetable(
        stopId=stop.id,
        stopName=stop.name,
        dayTypes=[
            schemas.StopDayType(
                name=calendar.name,
                days=[
                    day
                    for day in timetable_schemas.TransportWeekday
                    if getattr(calendar, day.value)
                ],
                publicHolidays=calendar.runs_on_public_holidays,
                times=[
                    item
                    for _, item in sorted(
                        times[calendar.id],
                        key=lambda pair: (pair[0], pair[1].routeNumber),
                    )
                ],
            )
            for calendar in calendars
        ],
    )
