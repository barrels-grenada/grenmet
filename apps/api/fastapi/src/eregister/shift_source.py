"""Which hours of the station are done and its newest METAR, for the shift handover.

Installed from the eregister manifest's ``registrations`` (see
``src/shift_records.py``). The hours are those of the missing-hours view; nothing about
who observed leaves here.
"""

import asyncio
from datetime import UTC, date, datetime

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from src import shift_records
from src.shift_records import HourState, Report, Unavailable

from . import database

#: The request holds a main database connection meanwhile.
TIMEOUT_SECONDS = 5


async def hour_states(
    session: AsyncSession, first: date, last: date
) -> list[HourState]:
    # Imported when called: registration runs while ``src.database`` is loading.
    from . import deliveries, missing_hours, registry
    from .qms import STATION_ID

    register = database.create_session()
    if register is None:
        raise Unavailable
    sent = await deliveries.sent_rows(
        session, station_id=STATION_ID, first=first, last=last
    )
    try:
        async with asyncio.timeout(TIMEOUT_SECONDS), register:
            station = await registry.get(register, STATION_ID)
            recorded = await missing_hours.recorded_rows(
                register, station_id=STATION_ID, first=first, last=last
            )
    except (SQLAlchemyError, OSError, TimeoutError) as exc:
        raise Unavailable from exc
    if station is None or not station.manual_hours_utc:
        raise Unavailable
    return [
        HourState(figure.hour, figure.status, figure.observation_state)
        for figure in missing_hours.hour_figures(
            expected_hours=station.manual_hours_utc,
            sent=sent,
            recorded=recorded,
            now=datetime.now(UTC),
            first=first,
            last=last,
        )
    ]


async def newest_metar() -> Report | None:
    from . import latest_metar

    register = database.create_session()
    if register is None:
        raise Unavailable
    try:
        async with asyncio.timeout(TIMEOUT_SECONDS), register:
            found = await latest_metar.newest_accepted(register)
    except (SQLAlchemyError, OSError, TimeoutError) as exc:
        raise Unavailable from exc
    return Report(*found) if found else None


def register() -> None:
    shift_records.register_register(hour_states, newest_metar)
