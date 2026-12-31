"""Whether a date is a public holiday, for modules that do not keep the list.

HR keeps the public holidays and transport must not import another product
(ADR-0077), so the two meet here: HR registers a source from its manifest's
``registrations`` and the bus calendar asks this module. With no source (HR
switched off) no date is a holiday.
"""

from collections.abc import Awaitable, Callable
from datetime import date

from sqlalchemy.ext.asyncio import AsyncSession

#: ``(main database session, day)`` to whether the day is a public holiday.
Source = Callable[[AsyncSession, date], Awaitable[bool]]

_source: Source | None = None


def register(source: Source) -> None:
    """Install the one source of public holidays."""
    global _source
    if _source is not None and _source is not source:
        raise ValueError("Public holidays already have a source")
    _source = source


async def is_holiday(session: AsyncSession, day: date) -> bool:
    if _source is None:
        return False
    return await _source(session, day)
