"""Registering an HR organisation behind its own global key (#3424 B10). RED until built.

``POST /hr/organisations`` was superuser-only. It now needs ``hr.organisations.create``;
a superuser holds every global key, and an administrator can be given just this action.
"""

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations.models import (
    Membership,
    OrganisationKind,
    OrganisationStatus,
    PlatformOrganisation,
)
from tests.auth.test_sign_in_setup import encryption_keys as encryption_keys
from tests.auth.test_sign_in_setup import mfa_headers
from tests.factories import make_role_with_permission, make_user

PATH = "/api/v1/hr/organisations"
PAYLOAD = {"id": "keyed_employer", "code": "KEYEMP", "name": "Keyed Employer"}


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


async def test_a_superuser_still_registers_an_organisation(
    async_client: httpx.AsyncClient, superuser_token_headers_async: dict[str, str]
) -> None:
    response = await async_client.post(
        PATH, headers=superuser_token_headers_async, json=PAYLOAD
    )
    assert response.status_code == 201, response.text


@pytest.mark.usefixtures("encryption_keys")
async def test_a_user_without_the_key_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    response = await async_client.post(
        PATH, headers=await _headers(db_async), json=PAYLOAD
    )
    assert response.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
async def test_a_user_with_only_this_key_registers_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers = await _headers(db_async, "hr.organisations.create")
    response = await async_client.post(PATH, headers=headers, json=PAYLOAD)
    assert response.status_code == 201, response.text
    # The key is for creating only: renaming stays superuser-only.
    renamed = await async_client.patch(
        f"{PATH}/{PAYLOAD['id']}", headers=headers, json={"name": "Renamed"}
    )
    assert renamed.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
async def test_a_holder_whose_session_did_not_pass_mfa_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers = await _headers(db_async, "hr.organisations.create", verified=False)
    response = await async_client.post(PATH, headers=headers, json=PAYLOAD)
    assert response.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize("reserved", ["admin", "auth", "login"])
async def test_a_delegated_holder_cannot_register_a_reserved_id(
    async_client: httpx.AsyncClient, db_async: AsyncSession, reserved: str
) -> None:
    headers = await _headers(db_async, "hr.organisations.create")
    response = await async_client.post(
        PATH, headers=headers, json={**PAYLOAD, "id": reserved}
    )
    assert response.status_code == 422, response.text


@pytest.mark.usefixtures("encryption_keys")
async def test_a_delegated_holder_cannot_adopt_an_existing_platform_organisation(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    tenant = PlatformOrganisation(
        id="existing_tenant",
        slug="existing-tenant",
        name="Existing Tenant",
        kind=OrganisationKind.BUSINESS.value,
        status=OrganisationStatus.ACTIVE.value,
    )
    db_async.add(tenant)
    await db_async.commit()
    headers = await _headers(db_async, "hr.organisations.create")
    response = await async_client.post(
        PATH, headers=headers, json={**PAYLOAD, "id": "existing_tenant"}
    )
    assert response.status_code == 409, response.text


@pytest.mark.usefixtures("encryption_keys")
async def test_a_delegated_holder_gets_no_membership_from_registering(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers = await _headers(db_async, "hr.organisations.create")
    response = await async_client.post(PATH, headers=headers, json=PAYLOAD)
    assert response.status_code == 201, response.text
    members = await db_async.scalars(
        select(Membership).where(Membership.organisation_id == PAYLOAD["id"])
    )
    assert list(members) == []
