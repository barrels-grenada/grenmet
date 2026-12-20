"""wxproducts' part of alert escalation (#3249): saved alert revisions.

Installed by ``register()`` from the wxproducts manifest's ``registrations``,
so ``cap`` imports no wxproducts code (see ``src/alert_sources.py``).
"""

from collections.abc import AsyncGenerator
from contextlib import aclosing
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from src import alert_sources
from src.alert_sources import SavedAlert

from .exceptions import WeatherUnavailable
from .schemas import values_as_dict


async def saved_alert(
    session: AsyncSession, product_id: UUID, revision: int
) -> SavedAlert:
    from . import service

    source = await service.pdf_source(session, product_id, revision, None)
    return SavedAlert(
        product_id=source.product_id,
        revision=source.revision,
        kind=source.kind,
        values=values_as_dict(source.values),
    )


async def weather_session() -> AsyncGenerator[AsyncSession]:
    from .dependencies import get_session

    async with aclosing(get_session()) as sessions:
        async for session in sessions:
            if session is None:
                raise WeatherUnavailable
            yield session


def register() -> None:
    alert_sources.register_source(saved_alert)
    alert_sources.register_session(weather_session)
