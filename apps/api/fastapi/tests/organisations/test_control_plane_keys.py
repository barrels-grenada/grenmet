"""Organisations control plane behind global keys (#3424 B4).

The admin routes for organisations, public sites and API keys checked the superuser
flag. Each now needs one global key; a superuser holds every one, so nothing changes
for them, and an administrator can be given a single action through a role.
"""

from datetime import UTC

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service, step_up, totp
from src.auth.permissions import ALL_PERMISSION_KEYS, DEFAULT_ROLES
from src.organisations.models import MembershipRole
from src.utils.datetime import utc_now
from tests.auth.test_sign_in_setup import encryption_keys as encryption_keys
from tests.auth.test_sign_in_setup import mfa_headers
from tests.factories import make_role_with_permission, make_user
from tests.organisations.support import headers_for, make_org

BASE = "/api/v1/organisations"
PLATFORM_READ = "organisations.platform.read"
PLATFORM_MANAGE = "organisations.platform.manage"
SITES = "organisations.sites.manage"
KEYS_READ = "organisations.api_keys.read"
KEYS_REVOKE = "organisations.api_keys.revoke"
DEVICES_READ = "organisations.push_agents.read"
DEVICES_PAIR = "organisations.push_agents.pair"
DEVICES_REVOKE = "organisations.push_agents.revoke"
CODES = f"{BASE}/admin/push-agents/pairing-codes"
ACTIONS = (
    ("list", "GET", BASE, PLATFORM_READ, None),
    ("sites_list", "GET", f"{BASE}/admin/sites", PLATFORM_READ, None),
    ("create", "POST", BASE, PLATFORM_MANAGE, {}),
    ("site_create", "POST", f"{BASE}/admin/sites", SITES, {}),
    ("api_keys_list", "GET", f"{BASE}/admin/api-keys", KEYS_READ, None),
    ("get_one", "GET", f"{BASE}/missing", PLATFORM_READ, None),
    ("roster", "GET", f"{BASE}/missing/admin/members", PLATFORM_READ, None),
    ("update_one", "PATCH", f"{BASE}/missing", PLATFORM_MANAGE, {}),
    ("site_update", "PATCH", f"{BASE}/admin/sites/missing", SITES, {}),
    ("verify", "POST", f"{BASE}/missing/verify", PLATFORM_MANAGE, {}),
    ("unverify", "POST", f"{BASE}/missing/unverify", PLATFORM_MANAGE, {}),
    ("apps", "PUT", f"{BASE}/missing/apps/bookings", PLATFORM_MANAGE, {}),
    ("revoke", "POST", f"{BASE}/admin/api-keys/missing/revoke", KEYS_REVOKE, None),
    ("codes_list", "GET", CODES, DEVICES_READ, None),
    ("code_cancel", "POST", f"{CODES}/missing/cancel", DEVICES_REVOKE, None),
)


async def _headers(db: AsyncSession, *keys: str) -> dict[str, str]:
    """A non-superuser holding ``keys`` through a role, on a session that passed MFA."""
    user = await make_user(db)
    if keys:
        role, _ = await make_role_with_permission(db, *keys)
        user.roles = [role]
        await db.commit()
    return await mfa_headers(db, user, verified=True)


@pytest.mark.parametrize(("name", "method", "path", "key", "body"), ACTIONS)
async def test_superuser_still_reaches_the_action(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    name: str,
    method: str,
    path: str,
    key: str,
    body: dict | None,
) -> None:
    _ = key
    response = await async_client.request(
        method, path, headers=superuser_token_headers_async, json=body
    )
    assert response.status_code not in (401, 403), name


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("name", "method", "path", "key", "body"), ACTIONS)
async def test_a_user_without_the_key_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    name: str,
    method: str,
    path: str,
    key: str,
    body: dict | None,
) -> None:
    _ = key
    headers = await _headers(db_async)
    response = await async_client.request(method, path, headers=headers, json=body)
    assert response.status_code == 403, name


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("name", "method", "path", "key", "body"), ACTIONS)
async def test_a_holder_of_the_key_reaches_it(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    name: str,
    method: str,
    path: str,
    key: str,
    body: dict | None,
) -> None:
    headers = await _headers(db_async, key)
    response = await async_client.request(method, path, headers=headers, json=body)
    assert response.status_code not in (401, 403), name


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("name", "method", "path", "key", "body"), ACTIONS)
async def test_a_key_for_another_action_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    name: str,
    method: str,
    path: str,
    key: str,
    body: dict | None,
) -> None:
    other = next(
        k
        for k in (PLATFORM_READ, PLATFORM_MANAGE, SITES, KEYS_READ, KEYS_REVOKE)
        if k != key
    )
    headers = await _headers(db_async, other)
    response = await async_client.request(method, path, headers=headers, json=body)
    assert response.status_code == 403, name


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("name", "method", "path", "key", "body"), ACTIONS)
async def test_a_key_holder_without_an_mfa_session_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    name: str,
    method: str,
    path: str,
    key: str,
    body: dict | None,
) -> None:
    user = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, key)
    user.roles = [role]
    await db_async.commit()
    headers = await mfa_headers(db_async, user, verified=False)
    response = await async_client.request(method, path, headers=headers, json=body)
    assert response.status_code == 403, name


@pytest.mark.usefixtures("encryption_keys")
async def test_revoke_needs_the_revoke_key_not_the_read_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers = await _headers(db_async, KEYS_READ)
    response = await async_client.post(
        f"{BASE}/admin/api-keys/missing/revoke", headers=headers
    )
    assert response.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
async def test_making_codes_does_not_carry_cancelling_them(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers = await _headers(db_async, DEVICES_PAIR, DEVICES_READ)
    response = await async_client.post(f"{CODES}/missing/cancel", headers=headers)
    assert response.status_code == 403


@pytest.mark.real_step_up
@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("name", "method", "path", "key", "body"), ACTIONS)
async def test_an_organisation_owner_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    name: str,
    method: str,
    path: str,
    key: str,
    body: dict | None,
) -> None:
    _ = key
    owner = await make_user(db_async)
    org = await make_org(
        db_async, "Owner Studio", members=((owner, MembershipRole.OWNER),)
    )
    headers = headers_for(owner, str(org.id))
    response = await async_client.request(method, path, headers=headers, json=body)
    assert response.status_code == 403, name


def test_the_new_keys_are_declared_and_console_admin_holds_them() -> None:
    assert {PLATFORM_READ, SITES} <= set(ALL_PERMISSION_KEYS)
    _, keys = DEFAULT_ROLES["console-admin"]
    assert {PLATFORM_READ, SITES, PLATFORM_MANAGE, KEYS_REVOKE} <= set(keys)


async def _stepped_up_headers(db: AsyncSession, *keys: str) -> dict[str, str]:
    """A non-superuser holding ``keys`` on a barrels-admin session with MFA and a fresh step-up."""
    user = await make_user(db)
    role, _ = await make_role_with_permission(db, *keys)
    user.roles = [role]
    user.totp_secret = totp.encrypt_secret(totp.generate_secret())
    user.totp_enabled = True
    await db.commit()
    now = utc_now()
    stored, _ = await service.create_session(
        session=db,
        user=user,
        app_name=step_up.STEP_UP_APP_KEY,
        enforce_approval=False,
        mfa_verified_at=now,
        step_up_verified_at=now.replace(tzinfo=UTC),
    )
    token, _ = service.issue_access_token_for_user(user=user, db_session=stored)
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.real_step_up
@pytest.mark.usefixtures("encryption_keys")
async def test_platform_manage_holder_cannot_write_members(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Member writes stay superuser-only (require_superuser_mfa), whatever the key."""
    member = await make_user(db_async)
    owner = await make_user(db_async)
    org = await make_org(
        db_async,
        "Roster Co",
        members=((owner, MembershipRole.OWNER), (member, MembershipRole.MEMBER)),
    )
    headers = await _stepped_up_headers(db_async, PLATFORM_MANAGE)
    membership_id = "missing"
    calls = (
        (
            "POST",
            f"{BASE}/{org.id}/admin/members",
            {"email": "x@example.com", "reason": "Support request"},
        ),
        (
            "PATCH",
            f"{BASE}/{org.id}/admin/members/{membership_id}",
            {"role": "admin", "reason": "Support request"},
        ),
        (
            "DELETE",
            f"{BASE}/{org.id}/admin/members/{membership_id}",
            {"reason": "Support request"},
        ),
    )
    for method, path, body in calls:
        response = await async_client.request(method, path, headers=headers, json=body)
        assert response.status_code == 403, (method, response.text)
        # Past the router's step-up gate: the refusal is the handler's superuser check.
        assert response.json().get("code") != "step_up_required", (
            method,
            response.text,
        )
        assert "Only a superuser can do this" in response.text, (method, response.text)
