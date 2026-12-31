import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations.models import MembershipRole
from tests.factories import make_user
from tests.organisations.support import make_org

from .support import World


@pytest.fixture
async def w(db_async: AsyncSession, async_client: httpx.AsyncClient) -> World:
    owner, driver, manager = [await make_user(db_async) for _ in range(3)]
    org = await make_org(
        db_async,
        "Airport",
        members=(
            (owner, MembershipRole.OWNER),
            (driver, MembershipRole.MEMBER),
            (manager, MembershipRole.MEMBER),
        ),
        apps=("fleet",),
    )
    world = World(db_async, async_client, org.id, owner, driver, manager)
    await world.grant(driver, "driver")
    await world.grant(manager, "manager")
    return world
