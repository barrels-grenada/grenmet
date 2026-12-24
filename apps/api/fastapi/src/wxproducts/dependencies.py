from collections.abc import AsyncGenerator
from typing import Annotated

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from src.baseline.product_author import (
    PRODUCT_ACTION_KEYS,
    AuthorDep,
    ProductAuthor,
    get_author,
)
from src.dependencies import get_db

from . import database
from .exceptions import WeatherUnavailable

# The author dependency moved to ``baseline`` (#2873): ``nhc`` asks it too.
__all__ = [
    "PRODUCT_ACTION_KEYS",
    "AdvisorySessionDep",
    "AuthorDep",
    "AuthoringSessionDep",
    "ProductAuthor",
    "WxProductsSessionDep",
    "get_author",
    "get_session",
    "require_session",
]


async def get_session() -> AsyncGenerator[AsyncSession | None]:
    session = database.create_session()
    if session is None:
        yield None
    else:
        async with session:
            yield session


WxProductsSessionDep = Annotated[AsyncSession | None, Depends(get_session)]
# Snapshot rollback must not expire the authenticated User in SessionDep.
AdvisorySessionDep = Annotated[AsyncSession, Depends(get_db, use_cache=False)]


async def require_session(session: WxProductsSessionDep) -> AsyncSession:
    if session is None:
        raise WeatherUnavailable()
    return session


AuthoringSessionDep = Annotated[AsyncSession, Depends(require_session)]
