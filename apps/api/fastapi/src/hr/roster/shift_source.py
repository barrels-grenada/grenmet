"""The roster's shift hours for the shift handover (``src/shift_records.py``)."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import shift_records
from src.hr.roster.models import ShiftCatalog
from src.shift_records import ShiftTimes


async def _shift_times(session: AsyncSession) -> list[ShiftTimes]:
    rows = await session.execute(
        select(ShiftCatalog.code, ShiftCatalog.start_time, ShiftCatalog.end_time)
        .where(ShiftCatalog.is_active.is_(True))
        .order_by(ShiftCatalog.code)
    )
    return [ShiftTimes(*row) for row in rows]


def register() -> None:
    shift_records.register_shifts(_shift_times)
