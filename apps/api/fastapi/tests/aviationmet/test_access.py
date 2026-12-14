"""``GET /aviationmet/org/access/me``: the caller's own aviationmet keys, per organisation."""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations.models import MembershipRole
from tests.aviationmet.test_warning_routes import API, _grant, _world
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

pytestmark = pytest.mark.asyncio

URL = f"{API}/access/me"


async def _keys(client: httpx.AsyncClient, headers: dict[str, str]) -> list[str]:
    response = await client.get(URL, headers=headers)
    assert response.status_code == 200, response.text
    keys: list[str] = response.json()["permission_keys"]
    return keys


async def test_a_holder_of_the_issue_key_sees_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    forecaster = await _keys(async_client, world.h(world.forecaster))
    assert "aviationmet.warnings.issue" in forecaster
    assert "aviationmet.warnings.cancel" in forecaster
    assert "aviationmet.warnings.amend" in forecaster
    assert all(k.startswith("aviationmet.") for k in forecaster)
    assert forecaster == sorted(forecaster)
    assert "aviationmet.warnings.issue" in await _keys(
        async_client, world.h(world.owner)
    )


async def test_a_non_holder_does_not_see_the_issue_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    checker = await _keys(async_client, world.h(world.checker))
    assert "aviationmet.warnings.check" in checker
    assert "aviationmet.warnings.issue" not in checker
    assert "aviationmet.warnings.cancel" not in checker
    assert "aviationmet.warnings.amend" not in checker
    # No aviationmet key at all: the read gate refuses.
    refused = await async_client.get(URL, headers=world.h(world.plain))
    assert refused.status_code == 403, refused.text


async def test_another_organisations_grants_never_leak(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    # The forecaster is a plain member of a second organisation, with no grants.
    other = await make_org(
        db_async,
        "Other desk",
        members=(
            (await make_user(db_async), MembershipRole.OWNER),
            (world.forecaster, MembershipRole.MEMBER),
        ),
        apps=("aviationmet",),
    )
    refused = await async_client.get(
        URL, headers=headers_for(world.forecaster, other.id)
    )
    assert refused.status_code == 403, refused.text
    # Granting there gives the reader a read-only bundle: no issue key leaks over.
    await _grant(db_async, other.id, world.forecaster, "aviationmet-checker")
    held = await _keys(async_client, headers_for(world.forecaster, other.id))
    assert "aviationmet.warnings.issue" not in held
    assert "aviationmet.warnings.issue" in await _keys(
        async_client, world.h(world.forecaster)
    )


async def test_it_is_refused_without_a_session(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    response = await async_client.get(
        URL, headers={"X-Barrels-Organisation": world.org_id}
    )
    assert response.status_code in (401, 403)


async def test_only_aviationmet_keys_come_back_for_an_owner_of_two_products(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    owner = await make_user(db_async)
    org = await make_org(
        db_async,
        "Two products",
        members=((owner, MembershipRole.OWNER),),
        apps=("aviationmet", "events"),
    )
    keys = await _keys(async_client, headers_for(owner, org.id))
    assert "aviationmet.warnings.issue" in keys
    assert keys
    assert all(k.startswith("aviationmet.") for k in keys)
