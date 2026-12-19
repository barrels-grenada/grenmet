"""Wait for a concurrent task to be blocked on a database lock (issue #2601).

A fixed ``asyncio.sleep`` only guesses that the other task has reached its lock. On a
slow runner the guess is wrong and the test passes without exercising the race. These
helpers poll ``pg_stat_activity`` instead, so the test continues the moment the other
backend is really waiting, and fails with a clear message when it never does.
"""

import asyncio
import time
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.database import async_session_factory

SessionFactory = Callable[[], AbstractAsyncContextManager[AsyncSession]]

_POLL_SECONDS = 0.02

_BLOCKED_BACKENDS = text(
    """
    SELECT count(*)
    FROM pg_stat_activity
    WHERE datname = current_database()
      AND pid <> pg_backend_pid()
      AND wait_event_type = 'Lock'
    """
)


async def wait_until_blocked(
    *,
    count: int = 1,
    within: float = 10.0,
    session_factory: SessionFactory = async_session_factory,
) -> None:
    """Return once at least ``count`` other backends wait on a lock.

    Pass ``session_factory`` when the race runs on another database. Uses its own
    short-lived connection, so it never takes part in the race. Raises
    ``AssertionError`` after ``within`` seconds.
    """
    deadline = time.monotonic() + within
    blocked = 0
    while True:
        async with session_factory() as session:
            blocked = (await session.execute(_BLOCKED_BACKENDS)).scalar_one()
        if blocked >= count:
            return
        if time.monotonic() >= deadline:
            raise AssertionError(
                f"expected {count} backend(s) waiting on a lock within {within}s, "
                f"saw {blocked}"
            )
        await asyncio.sleep(_POLL_SECONDS)  # sleep-ok: poll interval


async def wait_until(predicate: Callable[[], bool], *, within: float = 10.0) -> None:
    """Return once ``predicate()`` is true: for ordering between in-process tasks
    or threads that no event covers. Raises ``AssertionError`` after ``within`` seconds."""
    deadline = time.monotonic() + within
    while not predicate():
        if time.monotonic() >= deadline:
            raise AssertionError(f"condition not met within {within}s")
        await asyncio.sleep(_POLL_SECONDS)  # sleep-ok: poll interval
