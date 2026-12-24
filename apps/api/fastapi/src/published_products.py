"""The published weather products other modules read (#3001, ADR-0077).

``forecasts`` builds the public forecast, the newsletter lines and the sector
outlook from what GMS has published. Both are products and products never import
one another, so they meet here: ``wxproducts`` registers its source and its
database session from its manifest's ``registrations``; ``forecasts`` asks this
module without knowing who answers.

Plain data in, plain data out. With no source registered (weather products
switched off) the answer is an empty list and there is no session.
"""

from collections.abc import AsyncGenerator, Awaitable, Callable, Sequence
from contextlib import AbstractAsyncContextManager, aclosing, asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Annotated
from uuid import UUID

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from src.product_values import ISSUE_HOURS, ProductKind, local_time


@dataclass(frozen=True)
class PublishedIssue:
    """One published revision: its kind, form values as strings and publication time."""

    id: UUID
    revision: int
    kind: ProductKind
    #: ISO 8601 with an offset.
    published_at: str
    values: dict[str, str]


def is_current(issue: PublishedIssue, now: datetime) -> bool:
    """True while the issue is in force: published, issued and inside its validity."""
    values = issue.values
    try:
        if issue.kind in ISSUE_HOURS:
            issued = local_time(
                f"{values.get('issuedAt', '')[:10]}T{ISSUE_HOURS[issue.kind]:02}:00"
            )
            start = issued
            end = issued.replace(hour=7) + timedelta(
                days=5 if issue.kind == "evening" else 1
            )
        else:
            issued = local_time(values.get("issuedAt", ""))
            start = local_time(values.get("validFrom", ""))
            end = local_time(values.get("validTo", ""))
        published = datetime.fromisoformat(issue.published_at)
        return published <= now and issued <= now and start <= now < end
    except ValueError, OverflowError:
        return False


#: ``(session, now, also_at, at_the_read)`` to the products in force at ``now`` (now by
#: default), at one of the other times or, when asked, just after the read.
PublishedSource = Callable[
    [AsyncSession, datetime | None, Sequence[datetime], bool],
    Awaitable[list[PublishedIssue]],
]
#: FastAPI-style dependency body: yields the weather session, or None when there is none.
WeatherSessionSource = Callable[[], AsyncGenerator[AsyncSession | None]]

_source: PublishedSource | None = None
_session: WeatherSessionSource | None = None


def register_source(source: PublishedSource) -> None:
    """Install the one source of published products."""
    global _source
    if _source is not None and _source is not source:
        raise ValueError("Published products already have a source")
    _source = source


def register_session(session: WeatherSessionSource) -> None:
    """Install the one provider of the weather database session."""
    global _session
    if _session is not None and _session is not session:
        raise ValueError("Published products already have a session source")
    _session = session


async def list_current(
    session: AsyncSession,
    *,
    now: datetime | None = None,
    also_at: Sequence[datetime] = (),
    at_the_read: bool = False,
) -> list[PublishedIssue]:
    """Products in force, newest issue first; none with no source registered.

    ``also_at`` adds what is in force at other times, judged on the same read.
    ``at_the_read`` adds what is in force just after it: the read may wait, and what
    was replaced meanwhile is gone from it, so the replacement must count.
    """
    if _source is None:
        return []
    return await _source(session, now, also_at, at_the_read)


async def weather_session() -> AsyncGenerator[AsyncSession | None]:
    """FastAPI dependency: the weather session, or None when there is none."""
    if _session is None:
        yield None
        return
    async with aclosing(_session()) as sessions:
        async for session in sessions:
            yield session


def open_session() -> AbstractAsyncContextManager[AsyncSession | None]:
    """The weather session outside a request (the worker); None when there is none."""
    return asynccontextmanager(weather_session)()


WeatherSessionDep = Annotated[AsyncSession | None, Depends(weather_session)]
