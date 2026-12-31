"""wxproducts' part of the published-products hook (#3001): what is in force.

Installed by ``register()`` from the wxproducts manifest's ``registrations``, so
the ``forecasts`` module imports no wxproducts code (see
``src/published_products.py``).
"""

from collections.abc import AsyncGenerator, Sequence
from contextlib import aclosing
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from src import published_products
from src.published_products import PublishedIssue

from .schemas import PublishedProduct, values_as_dict


def issue(product: PublishedProduct) -> PublishedIssue:
    return PublishedIssue(
        id=product.id,
        revision=product.revision,
        kind=product.kind,
        published_at=product.publishedAt,
        values=values_as_dict(product.values),
    )


async def list_current(
    session: AsyncSession,
    now: datetime | None,
    also_at: Sequence[datetime] = (),
    at_the_read: bool = False,
) -> list[PublishedIssue]:
    # Imported when called: registration runs while ``src.database`` is loading.
    from . import service

    return [
        issue(product)
        for product in await service.list_published_products(
            session, None, now=now, also_at=also_at, at_the_read=at_the_read
        )
    ]


async def weather_session() -> AsyncGenerator[AsyncSession | None]:
    from .dependencies import get_session

    async with aclosing(get_session()) as sessions:
        async for session in sessions:
            yield session


def register() -> None:
    published_products.register_source(list_current)
    published_products.register_session(weather_session)
