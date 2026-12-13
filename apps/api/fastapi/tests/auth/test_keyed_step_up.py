"""Organiser approval and the app-open send behind global keys with step-up (#3424 B10).

RED until built. Both routes were superuser-only with a fresh step-up. Each now needs a
global key (a superuser holds every one, and keeps today's gate) and a holder who is not
a superuser must also have an MFA-passed session with a fresh step-up, like the other
staff step-up routes.
"""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from tests.auth.test_step_up import make_admin
from tests.auth.test_step_up import setup as setup
from tests.factories import make_role_with_permission

pytestmark = [pytest.mark.real_step_up, pytest.mark.asyncio]

ORG = "org_" + "0" * 16
ROUTES = (
    (
        "approve_organiser",
        "POST",
        f"/api/v1/admin/moderation/organisers/{ORG}/approve",
        "events.organisers.approve",
        {"reason": "Checked the organiser's documents"},
    ),
    (
        "app_open",
        "POST",
        "/api/v1/subscriptions/admin/app-open/hr",
        "app_waitlists.app_open.send",
        {"dry_run": True},
    ),
)


async def _holder(db: AsyncSession, *keys: str, stepped_up: bool = True):
    admin = await make_admin(db, superuser=False, stepped_up=stepped_up)
    if keys:
        role, _ = await make_role_with_permission(db, *keys)
        await db.refresh(admin.user, attribute_names=["roles"])
        admin.user.roles.append(role)
        await db.commit()
    return admin


@pytest.mark.parametrize(("name", "method", "path", "key", "body"), ROUTES)
async def test_a_holder_with_a_fresh_step_up_reaches_the_route(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    name: str,
    method: str,
    path: str,
    key: str,
    body: dict,
) -> None:
    admin = await _holder(db_async, key)
    response = await async_client.request(
        method, path, headers=admin.headers, json=body
    )
    assert response.status_code not in (401, 403), (name, response.text)


@pytest.mark.parametrize(("name", "method", "path", "key", "body"), ROUTES)
async def test_a_holder_without_a_step_up_is_asked_for_one(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    name: str,
    method: str,
    path: str,
    key: str,
    body: dict,
) -> None:
    admin = await _holder(db_async, key, stepped_up=False)
    response = await async_client.request(
        method, path, headers=admin.headers, json=body
    )
    assert response.status_code == 403, name
    assert response.json().get("code") == "step_up_required", name


@pytest.mark.parametrize(("name", "method", "path", "key", "body"), ROUTES)
async def test_a_stepped_up_user_without_the_key_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    name: str,
    method: str,
    path: str,
    key: str,
    body: dict,
) -> None:
    _ = key
    admin = await _holder(db_async)
    response = await async_client.request(
        method, path, headers=admin.headers, json=body
    )
    assert response.status_code == 403, name
    assert response.json().get("code") != "step_up_required", name


@pytest.mark.parametrize(("name", "method", "path", "key", "body"), ROUTES)
async def test_a_superuser_keeps_todays_gate(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    name: str,
    method: str,
    path: str,
    key: str,
    body: dict,
) -> None:
    _ = key
    stepped = await make_admin(db_async, stepped_up=True)
    ok = await async_client.request(method, path, headers=stepped.headers, json=body)
    assert ok.status_code not in (401, 403), (name, ok.text)
    not_stepped = await make_admin(db_async, stepped_up=False)
    asked = await async_client.request(
        method, path, headers=not_stepped.headers, json=body
    )
    assert asked.status_code == 403
    assert asked.json().get("code") == "step_up_required"
