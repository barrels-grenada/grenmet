"""Two staff actions ask a superuser for a recent code (ADR-0070 section 3).

Add staff with roles writes the same grant as ``POST /auth/role-assignments``, and a
sign-in setup link opens an account like ``/activation``, so each follows the rule of
its match: a superuser needs a fresh step-up on the admin console or GMS portal session
that sends the request. Delegated managers are not asked (section 6).
"""

import uuid
from datetime import timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import Role, RoleAssignmentScope, User, UserRoleAssignment
from src.auth.utils import create_access_token
from src.staff.service import employment_for
from src.utils.datetime import utc_now
from tests.auth.test_sign_in_setup import mfa_headers
from tests.auth.test_step_up import _needs_step_up, make_admin
from tests.auth.test_step_up import setup as setup
from tests.baseline.test_add_staff import ALL_KEYS, URL, _body, _seed
from tests.factories import (
    assign_role,
    make_role_with_permission,
    make_supervised_pair,
    make_user,
)

pytestmark = pytest.mark.real_step_up

#: Sessions with no recent code: both that could take one, another app's, and none.
STALE = ["gaa-admin", "barrels-admin", "hr", "sid-less"]


async def _superuser_headers(db: AsyncSession, kind: str) -> dict[str, str]:
    admin = await make_admin(db, app_name=None if kind == "sid-less" else kind)
    if kind != "sid-less":
        return admin.headers
    token = create_access_token(admin.user.id, expires_delta=timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


async def _ordinary_role(db: AsyncSession) -> uuid.UUID:
    role, _ = await make_role_with_permission(
        db, "profile.read", role_name=f"plain-{uuid.uuid4().hex[:8]}"
    )
    await db.commit()
    return role.id


async def _delegated(db: AsyncSession, *keys: str) -> dict[str, str]:
    manager = await make_admin(db, app_name="gaa-admin", superuser=False)
    role, _ = await make_role_with_permission(db, *keys)
    await assign_role(
        db,
        user=manager.user,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="gaa",
    )
    await db.commit()
    return manager.headers


async def _grants(db: AsyncSession, role_id: uuid.UUID) -> int:
    count = await db.scalar(
        select(func.count())
        .select_from(UserRoleAssignment)
        .where(UserRoleAssignment.role_id == role_id)
    )
    return count or 0


@pytest.mark.parametrize("kind", STALE)
async def test_add_staff_with_roles_needs_a_recent_code_and_saves_nothing_without(
    async_client: AsyncClient, db_async: AsyncSession, kind: str
) -> None:
    await _seed(db_async)
    role_id = await _ordinary_role(db_async)
    headers = await _superuser_headers(db_async, kind)
    # A verified email, so nothing but the code stands between the caller and the grant.
    person = await make_user(db_async)
    person.email_verified_at = utc_now()
    await db_async.commit()
    person_id = person.id
    response = await async_client.post(
        URL, json=_body(person.email, role_ids=[str(role_id)]), headers=headers
    )
    assert _needs_step_up(response), response.text
    db_async.expire_all()
    assert await employment_for(db_async, person_id) is None
    assert await _grants(db_async, role_id) == 0


@pytest.mark.parametrize("kind", ["gaa-admin", "barrels-admin"])
async def test_add_staff_with_roles_goes_through_after_the_code(
    async_client: AsyncClient, db_async: AsyncSession, kind: str
) -> None:
    await _seed(db_async)
    role_id = await _ordinary_role(db_async)
    admin = await make_admin(db_async, app_name=kind, stepped_up=True)
    # Extra roles go only to a person whose email is verified.
    person = await make_user(db_async)
    person.email_verified_at = utc_now()
    await db_async.commit()
    response = await async_client.post(
        URL, json=_body(person.email, role_ids=[str(role_id)]), headers=admin.headers
    )
    assert response.status_code == 200, response.text
    db_async.expire_all()
    assert await _grants(db_async, role_id) == 1


async def test_a_console_role_still_needs_the_console_session(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db_async)
    await _seed(db_async)
    role_id = await db_async.scalar(select(Role.id).where(Role.name == "console-staff"))
    admin = await make_admin(db_async, app_name="gaa-admin", stepped_up=True)
    response = await async_client.post(
        URL,
        json=_body("console@example.com", role_ids=[str(role_id)]),
        headers=admin.headers,
    )
    assert _needs_step_up(response), response.text


@pytest.mark.parametrize("extra", [{}, {"role_ids": []}])
@pytest.mark.parametrize("kind", ["hr", "gaa-admin"])
async def test_add_staff_without_roles_asks_for_no_code(
    async_client: AsyncClient,
    db_async: AsyncSession,
    kind: str,
    extra: dict[str, list[str]],
) -> None:
    """Barrels HR sends no roles: ordinary staff access stays as it is, like approving a
    registration."""
    await _seed(db_async)
    headers = await _superuser_headers(db_async, kind)
    response = await async_client.post(
        URL,
        json=_body(f"new-{uuid.uuid4().hex[:8]}@example.com", **extra),
        headers=headers,
    )
    assert response.status_code == 200, response.text


async def test_a_delegated_manager_is_not_asked_when_adding_staff(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    headers = await _delegated(db_async, *ALL_KEYS)
    staff_id = await db_async.scalar(select(Role.id).where(Role.name == "staff"))
    response = await async_client.post(
        URL,
        json=_body("delegated@example.com", role_ids=[str(staff_id)]),
        headers=headers,
    )
    assert response.status_code == 200, response.text


def _setup_url(user: User) -> str:
    return f"/api/v1/auth/onboarding/{user.id}/sign-in-setup"


SETUP_BODY = {"identity_confirmed": True, "reason": "Work mailbox is not live yet"}


@pytest.mark.parametrize("kind", STALE)
async def test_a_sign_in_setup_link_needs_a_recent_code(
    async_client: AsyncClient, db_async: AsyncSession, kind: str
) -> None:
    person = await make_user(db_async)
    url = _setup_url(person)
    headers = await _superuser_headers(db_async, kind)
    response = await async_client.post(url, json=SETUP_BODY, headers=headers)
    assert response.status_code == 403, response.text
    if kind != "sid-less":  # a token with no session fails the two-step check first
        assert _needs_step_up(response), response.text


async def test_a_delegated_manager_is_not_asked_for_a_sign_in_setup_link(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    supervisor, employee, _, _ = await make_supervised_pair(
        db_async, "user.sign_in_setup.issue"
    )
    url = _setup_url(employee)
    headers = await mfa_headers(db_async, supervisor)
    response = await async_client.post(url, json=SETUP_BODY, headers=headers)
    assert response.status_code == 201, response.text


async def test_a_sign_in_setup_link_is_issued_after_the_code(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    person = await make_user(db_async)
    url = _setup_url(person)
    admin = await make_admin(db_async, app_name="gaa-admin", stepped_up=True)
    response = await async_client.post(url, json=SETUP_BODY, headers=admin.headers)
    assert response.status_code == 201, response.text
