import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from .support import World, make_world


@pytest.fixture
async def w(db_async: AsyncSession, async_client: httpx.AsyncClient) -> World:
    return await make_world(db_async, async_client)
