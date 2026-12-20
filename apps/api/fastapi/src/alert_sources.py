"""One saved GMS alert revision, for raising it to a CAP warning draft (#3249).

``cap`` turns a forecaster's saved GMS alert into a warning draft. Both are
products and products never import one another (ADR-0077), so they meet here:
``wxproducts`` registers its source from its manifest's ``registrations``, and
``cap`` asks this module without knowing who answers.

Plain data in, plain data out. With no source registered (weather products
switched off) the answer is the same 503 a down weather database gives.

The weather session hook also serves the observations list and the aerodrome
report source in aviation_reports (#3001), which read the weather database
without importing wxproducts.
"""

from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import aclosing, asynccontextmanager
from dataclasses import dataclass
from typing import Annotated
from uuid import UUID

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppException


@dataclass(frozen=True)
class SavedAlert:
    """One saved revision: its kind and its form values as strings."""

    product_id: UUID
    revision: int
    kind: str
    values: dict[str, str]


#: ``(session, product id, revision)`` to the saved revision, or a not-found error.
SavedAlertSource = Callable[[AsyncSession, UUID, int], Awaitable[SavedAlert]]
#: FastAPI dependency body: yields the weather session, or refuses with 503.
WeatherSessionSource = Callable[[], AsyncGenerator[AsyncSession]]

_source: SavedAlertSource | None = None
_session: WeatherSessionSource | None = None


class WeatherUnavailable(AppException):
    def __init__(self) -> None:
        super().__init__("Weather products are unavailable. Try again.", 503)


def register_source(source: SavedAlertSource) -> None:
    """Install the one source of saved GMS alert revisions."""
    global _source
    if _source is not None and _source is not source:
        raise ValueError("Escalation already has a saved alert source")
    _source = source


def register_session(session: WeatherSessionSource) -> None:
    """Install the one provider of the weather database session."""
    global _session
    if _session is not None and _session is not session:
        raise ValueError("Escalation already has a weather session source")
    _session = session


async def weather_session() -> AsyncGenerator[AsyncSession]:
    """FastAPI dependency: the weather session, or 503 when there is none."""
    if _session is None:
        raise WeatherUnavailable
    async with aclosing(_session()) as sessions:
        async for session in sessions:
            yield session


@asynccontextmanager
async def open_weather_session() -> AsyncGenerator[AsyncSession]:
    """The weather session for code outside a request; raises like the dependency."""
    async with aclosing(weather_session()) as sessions:
        yield await anext(sessions)


async def saved_alert(
    session: AsyncSession, product_id: UUID, revision: int
) -> SavedAlert:
    if _source is None:
        raise WeatherUnavailable
    return await _source(session, product_id, revision)


WeatherSessionDep = Annotated[AsyncSession, Depends(weather_session)]
