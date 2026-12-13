"""The cross-organisation contacts list behind its own global key (#3424 B10). RED until built.

``GET /contacts/admin/contacts`` was superuser-only. It now needs ``contacts.admin.read``;
a superuser holds every global key, and a holder who is not a superuser needs a session
that passed two-step verification.
"""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from tests.auth.test_sign_in_setup import encryption_keys as encryption_keys
from tests.auth.test_sign_in_setup import mfa_headers
from tests.factories import make_role_with_permission, make_user

PATH = "/api/v1/contacts/admin/contacts"


async def _headers(
    db: AsyncSession, *keys: str, verified: bool = True
) -> dict[str, str]:
    user = await make_user(db)
    if keys:
        role, _ = await make_role_with_permission(db, *keys)
        user.roles = [role]
        await db.commit()
    return await mfa_headers(db, user, verified=verified)


async def test_a_superuser_still_lists_contacts(
    async_client: httpx.AsyncClient, superuser_token_headers_async: dict[str, str]
) -> None:
    response = await async_client.get(PATH, headers=superuser_token_headers_async)
    assert response.status_code == 200, response.text


@pytest.mark.usefixtures("encryption_keys")
async def test_a_user_without_the_key_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    response = await async_client.get(PATH, headers=await _headers(db_async))
    assert response.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
async def test_a_user_with_the_key_lists_contacts(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers = await _headers(db_async, "contacts.admin.read")
    response = await async_client.get(PATH, headers=headers)
    assert response.status_code == 200, response.text


@pytest.mark.usefixtures("encryption_keys")
async def test_a_holder_whose_session_did_not_pass_mfa_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers = await _headers(db_async, "contacts.admin.read", verified=False)
    response = await async_client.get(PATH, headers=headers)
    assert response.status_code == 403
