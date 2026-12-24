"""What the shift handover fills in, read for people who hold only the handover's key.

TAFs and warnings are this module's own and stay within the organisation. The weather
products, the observation register and the roster belong to other modules
(``src/shift_records.py``) and to the Met Service, so only its organisation gets them.
"""

from collections.abc import Awaitable
from datetime import datetime, time, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import shift_records as sources
from src.notifications import gms
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA

from . import rendering
from .models import AviationWarning, Taf, TafMessageType, WarningStatus
from .schemas_handover import (
    ShiftHour,
    ShiftMetar,
    ShiftMetarReading,
    ShiftProduct,
    ShiftRecords,
    ShiftTaf,
    ShiftTimes,
    ShiftWarning,
)

#: The shift before the one at work began less than two days ago, and the one at work
#: ends tomorrow at the latest.
DAYS_BACK = 2
DAYS_AHEAD = 1


async def _or_none[T](reading: Awaitable[T]) -> T | None:
    try:
        return await reading
    except sources.Unavailable:
        return None


async def shift_records(session: AsyncSession, *, organisation_id: str) -> ShiftRecords:
    now = utc_now()
    today = datetime.now(GRENADA).date()
    first = today - timedelta(days=DAYS_BACK)
    # In the evening the day in UTC is one ahead of the day in Grenada.
    last = today + timedelta(days=DAYS_AHEAD)
    products = hours = metar = shifts = None
    if organisation_id == gms.organisation_id():
        products = await _or_none(sources.products(first, last))
        hours = await _or_none(sources.hours(session, first, last))
        shifts = await _or_none(sources.shifts(session))
        try:
            newest = await sources.metar()
        except sources.Unavailable:
            pass
        else:
            metar = ShiftMetarReading(
                newest=ShiftMetar(observed_at=newest.observed_at, text=newest.text)
                if newest
                else None
            )
    tafs = await session.scalars(
        select(Taf)
        .where(
            Taf.organisation_id == organisation_id,
            Taf.message_type == TafMessageType.ORIGINAL.value,
            Taf.valid_from >= datetime.combine(first, time()),
            # Until the end of the last day, with the hours after midnight UTC.
            Taf.valid_from < datetime.combine(last + timedelta(days=2), time()),
        )
        .order_by(Taf.valid_from, Taf.id)
    )
    warnings = await session.scalars(
        select(AviationWarning)
        .where(
            AviationWarning.organisation_id == organisation_id,
            AviationWarning.status == WarningStatus.ISSUED.value,
            AviationWarning.valid_to > now,
        )
        .order_by(AviationWarning.valid_from, AviationWarning.id)
    )
    return ShiftRecords(
        first_day=first,
        last_day=last,
        products=None
        if products is None
        else [ShiftProduct.model_validate(p, from_attributes=True) for p in products],
        hours=None
        if hours is None
        else [ShiftHour.model_validate(h, from_attributes=True) for h in hours],
        metar=metar,
        shifts=None
        if shifts is None
        else [
            ShiftTimes(code=s.code, start_time=s.start, end_time=s.end) for s in shifts
        ],
        tafs=[ShiftTaf.model_validate(taf, from_attributes=True) for taf in tafs],
        warnings=[
            ShiftWarning(
                text=warning.issued_text or rendering.render_warning(warning),
                valid_from=warning.valid_from,
                valid_to=warning.valid_to,
            )
            for warning in warnings
        ],
    )
