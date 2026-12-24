"""HR's public holidays for other modules (``src.public_holidays``)."""

from datetime import date

from sqlalchemy import and_, exists, extract, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import public_holidays
from src.hr.roster.models import PublicHoliday


async def _is_holiday(session: AsyncSession, day: date) -> bool:
    found: bool | None = await session.scalar(
        select(
            exists().where(
                PublicHoliday.country_code == "GD",
                or_(
                    PublicHoliday.holiday_date == day,
                    # Entered once, kept every year, as HR's overtime reads it.
                    and_(
                        PublicHoliday.is_recurring.is_(True),
                        extract("month", PublicHoliday.holiday_date) == day.month,
                        extract("day", PublicHoliday.holiday_date) == day.day,
                    ),
                ),
            )
        )
    )
    return bool(found)


def register() -> None:
    public_holidays.register(_is_holiday)
