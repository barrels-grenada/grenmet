"""A key holder who is not a superuser may approve organisers, within two limits (#3424):
never an organiser they belong to, and never one that was rejected (a superuser may)."""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations.models import PlatformOrganisation
from tests.auth.test_step_up import make_admin
from tests.auth.test_step_up import setup as setup
from tests.events.roles import user_with_role
from tests.events.support import BASE, SessionFactory, client_with_real_roles
from tests.factories import make_role_with_permission

pytestmark = pytest.mark.asyncio

ADMIN = "/api/v1/admin/moderation/organisers"
KEY = "events.organisers.approve"


async def _pending_organiser(db: AsyncSession, name: str, owner=None):
    owner = owner or await user_with_role(db, None)
    async with client_with_real_roles(owner) as client:
        response = await client.post(f"{BASE}/manage/organiser", json={"name": name})
    assert response.status_code == 201, response.text
    return owner, response.json()["organisation_id"]


async def _holder(db: AsyncSession):
    """A non-superuser key holder with an MFA session and a fresh step-up."""
    admin = await make_admin(db, superuser=False)
    role, _ = await make_role_with_permission(db, KEY)
    await db.refresh(admin.user, attribute_names=["roles"])
    admin.user.roles.append(role)
    await db.commit()
    return admin


async def _approve(
    client: httpx.AsyncClient, headers: dict[str, str], org_id: str
) -> httpx.Response:
    return await client.post(
        f"{ADMIN}/{org_id}/approve",
        headers=headers,
        json={"reason": "Checked the documents"},
    )


async def test_a_holder_who_belongs_to_the_organiser_is_refused(
    async_client: httpx.AsyncClient, events_db: SessionFactory, db_async: AsyncSession
) -> None:
    _ = events_db
    holder = await _holder(db_async)
    _, org_id = await _pending_organiser(db_async, "Own Crew", holder.user)
    response = await _approve(async_client, holder.headers, org_id)
    assert response.status_code == 403, response.text
    org = await db_async.get(PlatformOrganisation, org_id)
    assert org is not None
    await db_async.refresh(org)
    assert org.verification_status == "pending"


async def test_a_holder_outside_the_organiser_approves_it(
    async_client: httpx.AsyncClient, events_db: SessionFactory, db_async: AsyncSession
) -> None:
    _ = events_db
    _, org_id = await _pending_organiser(db_async, "Other Crew")
    holder = await _holder(db_async)
    response = await _approve(async_client, holder.headers, org_id)
    assert response.status_code == 200, response.text


async def test_a_holder_cannot_approve_a_rejected_organiser(
    async_client: httpx.AsyncClient, events_db: SessionFactory, db_async: AsyncSession
) -> None:
    _ = events_db
    _, org_id = await _pending_organiser(db_async, "Rejected Crew")
    org = await db_async.get(PlatformOrganisation, org_id)
    assert org is not None
    org.verification_status = "rejected"
    org.verification_reason = "Not enough evidence"
    await db_async.commit()
    holder = await _holder(db_async)
    response = await _approve(async_client, holder.headers, org_id)
    assert response.status_code == 409, response.text
    await db_async.refresh(org)
    assert org.verification_status == "rejected"


async def test_a_superuser_may_approve_a_rejected_organiser(
    async_client: httpx.AsyncClient, events_db: SessionFactory, db_async: AsyncSession
) -> None:
    _ = events_db
    _, org_id = await _pending_organiser(db_async, "Second Chance Crew")
    org = await db_async.get(PlatformOrganisation, org_id)
    assert org is not None
    org.verification_status = "rejected"
    org.verification_reason = "Not enough evidence"
    await db_async.commit()
    admin = await make_admin(db_async)
    response = await _approve(async_client, admin.headers, org_id)
    assert response.status_code == 200, response.text
