"""Where the Met Office's records stand, for its shift handover (ADR-0077).

A handover fills in which forecasts went out, which hourly observations are done, the
newest METAR and the shift hours. Those records belong to ``wxproducts``, ``eregister``
and ``hr``, and products never import one another, so they meet here: each registers its
source from its manifest's ``registrations``, and ``aviationmet`` asks this module
without knowing who answers.

A state only, never what a draft says or who wrote it: people read this who may not open
the records themselves. ``Unavailable`` when a source is switched off or its database
does not answer: that must never look like "nothing was done".
"""

import asyncio
from collections.abc import Awaitable, Callable, Coroutine
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

#: For one source with a database of its own. They are read side by side and the page
#: waits ten seconds, so one that hangs leaves time for the answer of the others.
TIMEOUT_SECONDS = 5


class Unavailable(Exception):
    """A source could not say."""


#: Reads that were given up and still have to end.
_given_up: set[asyncio.Task[Any]] = set()


async def in_time[T](reading: Coroutine[Any, Any, T]) -> T:
    """The answer of a source that has a database session of its own, or ``Unavailable``.

    Not ``asyncio.timeout``: that waits until the session is closed, which hangs too.
    """
    task = asyncio.create_task(reading)
    try:
        await asyncio.wait({task}, timeout=TIMEOUT_SECONDS)
    finally:
        if not task.done():
            _given_up.add(task)
            task.add_done_callback(_ended)
            task.cancel()
    if task in _given_up:
        raise Unavailable
    return task.result()


def _ended(task: asyncio.Task[Any]) -> None:
    _given_up.discard(task)
    if not task.cancelled():
        # Read, so that it is not reported as never looked at.
        task.exception()


@dataclass(frozen=True)
class ProductState:
    """One saved product: which issue it is, and whether its latest text is published."""

    kind: str
    #: Grenada time as stored, ``YYYY-MM-DDTHH:MM``; empty on an undated draft.
    issued_at: str
    revision: int
    published_revision: int | None
    published_issued_at: str | None = None


@dataclass(frozen=True)
class HourState:
    """One expected hourly observation, in the words of the missing-hours view."""

    hour: datetime  # timezone aware
    status: str
    observation_state: str | None


@dataclass(frozen=True)
class Report:
    observed_at: datetime  # timezone aware
    text: str


@dataclass(frozen=True)
class ShiftTimes:
    """A shift of the roster's list: local wall-clock times, ``HH:MM``."""

    code: str
    start: str | None
    end: str | None


#: ``(first, last)`` Grenada days of issue, inclusive; undated drafts come too.
Products = Callable[[date, date], Awaitable[list[ProductState]]]
#: ``(main database session, first, last)`` UTC days, inclusive.
Hours = Callable[[AsyncSession, date, date], Awaitable[list[HourState]]]
#: The newest accepted METAR of the aerodrome, or ``None`` when there is none.
Metar = Callable[[], Awaitable[Report | None]]
#: ``(main database session)`` to the active shifts.
Shifts = Callable[[AsyncSession], Awaitable[list[ShiftTimes]]]

_products: Products | None = None
_hours: Hours | None = None
_metar: Metar | None = None
_shifts: Shifts | None = None


def register_products(source: Products) -> None:
    global _products
    _products = source


def register_register(hours: Hours, metar: Metar) -> None:
    global _hours, _metar
    _hours, _metar = hours, metar


def register_shifts(source: Shifts) -> None:
    global _shifts
    _shifts = source


async def products(first: date, last: date) -> list[ProductState]:
    if _products is None:
        raise Unavailable
    return await _products(first, last)


async def hours(session: AsyncSession, first: date, last: date) -> list[HourState]:
    if _hours is None:
        raise Unavailable
    return await _hours(session, first, last)


async def metar() -> Report | None:
    if _metar is None:
        raise Unavailable
    return await _metar()


async def shifts(session: AsyncSession) -> list[ShiftTimes]:
    if _shifts is None:
        raise Unavailable
    return await _shifts(session)
