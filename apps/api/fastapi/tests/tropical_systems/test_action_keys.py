"""The tropical system routes and their permission keys (moved from wxproducts, #3001).

Starting a system needs its own key on top of outlook access; reading stays on
grade access alone; a write body that names an actor is refused and the change
trail stores the signed-in user id only (#2906, #3423).
"""

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from tests.wxproducts.test_action_keys import _headers
from tests.wxproducts.test_action_keys import grade_access as grade_access
from tests.wxproducts.test_authoring import weather_sessions as weather_sessions

BASE = "/api/v1/wxproducts"
SYSTEM = {"name": "Invest 94L", "feature_type": "disturbance", "season": 2026}


@pytest.mark.usefixtures("grade_access")
async def test_starting_a_tropical_system_needs_its_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession, weather_sessions
) -> None:
    assert weather_sessions is not None
    others = await _headers(
        db_async,
        "wxproducts.systems.manage",
        "wxproducts.products.draft",
        "wxproducts.products.publish",
    )
    refused = await async_client.post(
        f"{BASE}/tropical-systems", headers=others, json=SYSTEM
    )
    assert refused.status_code == 403, refused.text
    creator = await _headers(db_async, "wxproducts.systems.create")
    created = await async_client.post(
        f"{BASE}/tropical-systems", headers=creator, json=SYSTEM
    )
    assert created.status_code == 201, created.text


@pytest.mark.usefixtures("grade_access")
async def test_reading_the_systems_stays_on_grade_access_alone(
    async_client: httpx.AsyncClient, db_async: AsyncSession, weather_sessions
) -> None:
    assert weather_sessions is not None
    nobody = await _headers(db_async)
    systems = await async_client.get(f"{BASE}/tropical-systems", headers=nobody)
    assert systems.status_code == 200, systems.text


async def test_outlook_access_is_checked_before_anything_else(
    async_client: httpx.AsyncClient,
    weather_sessions,
    superuser_token_headers_async: dict[str, str],
    monkeypatch,
) -> None:
    from src.baseline import product_access

    assert weather_sessions is not None

    async def marine_only(*_args):
        return ["marine"]

    monkeypatch.setattr(product_access, "allowed_kinds", marine_only)
    denied = await async_client.get(
        f"{BASE}/tropical-systems", headers=superuser_token_headers_async
    )
    assert denied.status_code == 403, denied.text


async def test_write_routes_stamp_the_actor_and_refuse_a_forged_one(
    async_client: httpx.AsyncClient,
    weather_sessions,
    superuser_token_headers_async: dict[str, str],
) -> None:
    headers = superuser_token_headers_async
    me = await async_client.get("/api/v1/auth/users/me", headers=headers)
    assert me.status_code == 200, me.text
    me_id = me.json()["id"]

    forged = await async_client.post(
        f"{BASE}/tropical-systems",
        headers=headers,
        json={**SYSTEM, "actor_id": "forged"},
    )
    assert forged.status_code == 422
    created = await async_client.post(
        f"{BASE}/tropical-systems", headers=headers, json=SYSTEM
    )
    assert created.status_code == 201, created.text
    patched = await async_client.patch(
        f"{BASE}/tropical-systems/{created.json()['id']}",
        headers=headers,
        json={"name": "Tropical Storm Kirk"},
    )
    assert patched.status_code == 200, patched.text

    async with weather_sessions() as session:
        change_rows = (
            await session.execute(
                text("SELECT actor_id, actor_name FROM tropical_system_changes")
            )
        ).all()
    assert [tuple(row) for row in change_rows] == [(me_id, None)] * 2
