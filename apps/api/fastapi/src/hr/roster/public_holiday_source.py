"""HR's public holidays for other modules (``src.public_holidays``)."""

from datetime import date

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import public_holidays
from src.hr.roster.models import PublicHoliday


async def _is_holiday(session: AsyncSession, day: date) -> bool:
    found: bool | None = await session.scalar(
        select(
            exists().where(
                PublicHoliday.holiday_date == day,
                PublicHoliday.country_code == "GD",
            )
        )
    )
    return bool(found)


def register() -> None:
    public_holidays.register(_is_holiday)
