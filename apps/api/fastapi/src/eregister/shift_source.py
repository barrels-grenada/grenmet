"""Which hours of the station are done and its newest METAR, for the shift handover.

Installed from the eregister manifest's ``registrations`` (see
``src/shift_records.py``). The hours are those of the missing-hours view; nothing about
who observed leaves here.
"""

from datetime import UTC, date, datetime

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from src import shift_records
from src.shift_records import HourState, Report, Unavailable, in_time

from . import database


async def hour_states(
    session: AsyncSession, first: date, last: date
) -> list[HourState]:
    # Imported when called: registration runs while ``src.database`` is loading.
    from . import deliveries, missing_hours
    from .qms import STATION_ID

    sent = await deliveries.sent_rows(
        session, station_id=STATION_ID, first=first, last=last
    )
    expected, recorded = await in_time(_recorded(first, last))
    return [
        HourState(figure.hour, figure.status, figure.observation_state)
        for figure in missing_hours.hour_figures(
            expected_hours=expected,
            sent=sent,
            recorded=recorded,
            now=datetime.now(UTC),
            first=first,
            last=last,
        )
    ]


async def _recorded(
    first: date, last: date
) -> tuple[list[int], list[tuple[datetime, str]]]:
    """The hours that the station reports, and the rows that the register holds."""
    from . import missing_hours, registry
    from .qms import STATION_ID

    register = database.create_session()
    if register is None:
        raise Unavailable
    try:
        async with register:
            station = await registry.get(register, STATION_ID)
            recorded = await missing_hours.recorded_rows(
                register, station_id=STATION_ID, first=first, last=last
            )
    except (SQLAlchemyError, OSError, TimeoutError) as exc:
        raise Unavailable from exc
    if station is None or not station.manual_hours_utc:
        raise Unavailable
    return list(station.manual_hours_utc), recorded


async def newest_metar() -> Report | None:
    return await in_time(_newest_metar())


async def _newest_metar() -> Report | None:
    from . import latest_metar

    register = database.create_session()
    if register is None:
        raise Unavailable
    try:
        async with register:
            found = await latest_metar.newest_accepted(register)
    except (SQLAlchemyError, OSError, TimeoutError) as exc:
        raise Unavailable from exc
    return Report(*found) if found else None


def register() -> None:
    shift_records.register_register(hour_states, newest_metar)
