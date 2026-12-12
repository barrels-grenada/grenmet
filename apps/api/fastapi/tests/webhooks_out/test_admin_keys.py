"""Platform-wide webhooks routes behind their own global keys (#3424 B10). RED until built.

``GET /webhooks-out/admin/endpoints`` and ``POST .../{id}/disable`` were superuser-only.
Each now needs one global key (``webhooks.admin.read``, ``webhooks.admin.disable``); a
superuser holds every global key, so nothing changes for them, and an administrator can
be given just one action through a role.
"""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from tests.auth.test_sign_in_setup import encryption_keys as encryption_keys
from tests.auth.test_sign_in_setup import mfa_headers
from tests.factories import make_role_with_permission, make_user

BASE = "/api/v1/webhooks-out/admin/endpoints"
MISSING = "whe_" + "0" * 32
ACTIONS = (
    ("list", "GET", BASE, "webhooks.admin.read", None),
    (
        "disable",
        "POST",
        f"{BASE}/{MISSING}/disable",
        "webhooks.admin.disable",
        {"reason": "Receiving endpoint is abusive"},
    ),
)


async def _headers(
    db: AsyncSession, *keys: str, verified: bool = True
) -> dict[str, str]:
    """A non-superuser holding ``keys`` through a role, on a session that passed MFA."""
    user = await make_user(db)
    if keys:
        role, _ = await make_role_with_permission(db, *keys)
        user.roles = [role]
        await db.commit()
    return await mfa_headers(db, user, verified=verified)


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
async def test_a_user_with_only_this_key_reaches_it_and_not_the_other(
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
    for other_name, other_method, other_path, other_key, other_body in ACTIONS:
        if other_key == key:
            continue
        refused = await async_client.request(
            other_method, other_path, headers=headers, json=other_body
        )
        assert refused.status_code == 403, other_name


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("name", "method", "path", "key", "body"), ACTIONS)
async def test_a_holder_whose_session_did_not_pass_mfa_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    name: str,
    method: str,
    path: str,
    key: str,
    body: dict | None,
) -> None:
    headers = await _headers(db_async, key, verified=False)
    response = await async_client.request(method, path, headers=headers, json=body)
    assert response.status_code == 403, name


def test_the_helper_refuses_an_undeclared_or_unelevated_key() -> None:
    from src.dependencies import require_global_permission

    with pytest.raises(ValueError, match="declared"):
        require_global_permission("webhooks.admin.nonsense")
    with pytest.raises(ValueError, match="elevated"):
        require_global_permission("cap.alert.create")
    require_global_permission("webhooks.admin.read")
