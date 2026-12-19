"""Configuring authored product grades behind a global key (#3424 B2).

``PUT /hr/setup/product-access/{kind}`` was superuser-only. It now needs the elevated
global key ``wxproducts.access.manage``; a superuser holds every key, so nothing
changes for them, and nobody else holds it until a superuser grants it. Holders may also read
the policies; a non-superuser holder needs a fresh step-up to write.
"""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.permissions import (
    ALL_PERMISSION_KEYS,
    DEFAULT_ROLES,
    TWO_STEP_PERMISSION_KEYS,
)
from tests.auth.test_sign_in_setup import encryption_keys as encryption_keys
from tests.auth.test_sign_in_setup import mfa_headers
from tests.auth.test_step_up import setup as setup  # autouse fixture
from tests.factories import make_role_with_permission, make_user

KEY = "wxproducts.access.manage"
PATH = "/api/v1/hr/setup/product-access/marine"
BODY = {"grade_ids": ["missing"]}


async def _headers(
    db: AsyncSession, *keys: str, verified: bool = True
) -> dict[str, str]:
    user = await make_user(db)
    if keys:
        role, _ = await make_role_with_permission(db, *keys)
        user.roles = [role]
        await db.commit()
    return await mfa_headers(db, user, verified=verified)


async def test_superuser_still_reaches_the_policy_write(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    response = await async_client.put(
        PATH, headers=superuser_token_headers_async, json=BODY
    )
    # 400 (unknown grade) means the route ran past every access check.
    assert response.status_code not in (401, 403)


@pytest.mark.usefixtures("encryption_keys")
async def test_a_user_without_the_key_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    response = await async_client.put(PATH, headers=await _headers(db_async), json=BODY)
    assert response.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
async def test_a_holder_of_the_key_reaches_the_policy_write(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    response = await async_client.put(
        PATH, headers=await _headers(db_async, KEY), json=BODY
    )
    assert response.status_code not in (401, 403)


@pytest.mark.usefixtures("encryption_keys")
async def test_a_key_holder_without_an_mfa_session_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers = await _headers(db_async, KEY, verified=False)
    response = await async_client.put(PATH, headers=headers, json=BODY)
    assert response.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
async def test_a_holder_can_read_the_policies_and_others_cannot(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    url = "/api/v1/hr/setup/product-access"
    held = await async_client.get(url, headers=await _headers(db_async, KEY))
    assert held.status_code == 200
    refused = await async_client.get(url, headers=await _headers(db_async))
    assert refused.status_code == 403


def test_the_key_is_declared_elevated_and_in_no_default_role() -> None:
    assert KEY in ALL_PERMISSION_KEYS
    assert KEY in TWO_STEP_PERMISSION_KEYS
    for role, (_, role_keys) in DEFAULT_ROLES.items():
        assert KEY not in role_keys, role


async def _stepped_holder(
    db: AsyncSession, *, stepped_up: bool, app_name: str | None = "barrels-admin"
) -> dict[str, str]:
    from tests.auth.test_step_up import make_admin

    holder = await make_admin(
        db, app_name=app_name, superuser=False, stepped_up=stepped_up
    )
    role, _ = await make_role_with_permission(db, KEY)
    await db.refresh(holder.user, ["roles"])
    holder.user.roles = [role]
    await db.commit()
    return holder.headers


@pytest.mark.real_step_up
async def test_a_holder_without_a_fresh_step_up_cannot_write(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    headers = await _stepped_holder(db_async, stepped_up=False)
    response = await async_client.put(PATH, headers=headers, json=BODY)
    assert response.status_code == 403
    assert response.json()["code"] == "step_up_required"


@pytest.mark.real_step_up
async def test_a_holder_with_a_fresh_step_up_reaches_the_write(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    headers = await _stepped_holder(db_async, stepped_up=True)
    response = await async_client.put(PATH, headers=headers, json=BODY)
    assert response.status_code == 400


@pytest.mark.real_step_up
@pytest.mark.parametrize("app_name", ["hr", "gms", None])
async def test_a_holder_stepped_up_on_another_app_session_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, app_name: str | None
) -> None:
    headers = await _stepped_holder(db_async, stepped_up=True, app_name=app_name)
    response = await async_client.put(PATH, headers=headers, json=BODY)
    assert response.status_code == 403
    assert response.json()["code"] == "step_up_required"


@pytest.mark.real_step_up
async def test_a_holder_stepped_up_on_the_gms_portal_session_reaches_the_write(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers = await _stepped_holder(db_async, stepped_up=True, app_name="gaa-admin")
    response = await async_client.put(PATH, headers=headers, json=BODY)
    assert response.status_code == 400
