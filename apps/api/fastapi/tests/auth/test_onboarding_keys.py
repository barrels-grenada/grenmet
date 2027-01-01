"""Account onboarding and CMS access behind global keys (#3424 slice 2).

The onboarding routes and ``cms_access`` on ``PATCH /auth/users/{id}`` were superuser-only.
Create, read, revoke and resend now have an elevated global key that a superuser holds
implicitly and no default role holds; a holder who is not a superuser needs an MFA-passed
session. Issuing an activation link and vouching mint access, so they stay superuser-only,
with an MFA session and a fresh step-up on the console or GMS portal session.
"""

import uuid
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.delegation import ordinary_role
from src.auth.models import Role, RoleAssignmentScope, User
from src.auth.permissions import (
    ALL_PERMISSION_KEYS,
    DEFAULT_ROLES,
    TWO_STEP_PERMISSION_KEYS,
)
from tests.auth.test_step_up import make_admin
from tests.auth.test_step_up import setup as setup
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

pytestmark = [pytest.mark.real_step_up, pytest.mark.asyncio]

BASE = "/api/v1/auth/onboarding"
PORTAL = "gaa-admin"
REASON = "Checked with the person's manager"
NEW_KEYS = (
    "user.onboarding_accounts.create",
    "user.onboarding.read",
    "user.activation.revoke",
    "user.verification.resend",
    "cms.access.assign",
)
ACCOUNT = {
    "email": "new.person@example.com",
    "username": "new.person",
    "first_name": "New",
    "last_name": "Person",
}

#: name, method, path template, key, body
ROUTES = (
    ("create", "POST", f"{BASE}/accounts", NEW_KEYS[0], ACCOUNT),
    ("read", "GET", BASE + "/{id}", NEW_KEYS[1], None),
    ("revoke", "DELETE", BASE + "/{id}/activation", NEW_KEYS[2], None),
    (
        "resend",
        "POST",
        BASE + "/{id}/resend-verification",
        NEW_KEYS[3],
        {"reason": REASON},
    ),
)
#: Superuser-only with a step-up: they mint access (#3424).
SUPERUSER_ROUTES = (
    (
        "issue",
        "POST",
        BASE + "/{id}/activation",
        None,
        {"identity_confirmed": True},
    ),
    (
        "vouch",
        "POST",
        BASE + "/{id}/admin-activate",
        None,
        {"reason": REASON, "expected_email": "{email}"},
    ),
)
IDS = [route[0] for route in ROUTES]
SUPERUSER_IDS = [route[0] for route in SUPERUSER_ROUTES]


async def _target(db: AsyncSession):
    user = await make_user(db)
    user.password_setup_pending = True
    await db.commit()
    return user


async def _holder(
    db: AsyncSession,
    *keys: str,
    app_name: str = PORTAL,
    stepped_up: bool = True,
    mfa: bool = True,
):
    admin = await make_admin(
        db, superuser=False, app_name=app_name, stepped_up=stepped_up, mfa=mfa
    )
    if keys:
        role, _ = await make_role_with_permission(db, *keys)
        await db.refresh(admin.user, attribute_names=["roles"])
        admin.user.roles.append(role)
        await db.commit()
    return admin


async def _call(client: httpx.AsyncClient, route, target, headers):
    _, method, path, _, body = route
    if isinstance(body, dict):
        body = {
            k: v.format(email=target.email) if isinstance(v, str) else v
            for k, v in body.items()
        }
    return await client.request(
        method, path.format(id=target.id), headers=headers, json=body
    )


def _step_up_required(response: httpx.Response) -> bool:
    return response.status_code == 403 and response.json().get("code") == (
        "step_up_required"
    )


@pytest.mark.parametrize(
    "route", [*ROUTES, *SUPERUSER_ROUTES], ids=[*IDS, *SUPERUSER_IDS]
)
async def test_a_superuser_with_a_stepped_up_portal_session_still_passes(
    async_client: httpx.AsyncClient, db_async: AsyncSession, route
) -> None:
    admin = await make_admin(db_async, app_name=PORTAL, stepped_up=True)
    target = await _target(db_async)
    response = await _call(async_client, route, target, admin.headers)
    assert response.status_code < 400, response.text


@pytest.mark.parametrize("route", ROUTES, ids=IDS)
async def test_a_holder_of_the_key_passes(
    async_client: httpx.AsyncClient, db_async: AsyncSession, route
) -> None:
    holder = await _holder(db_async, route[3], stepped_up=False)
    target = await _target(db_async)
    response = await _call(async_client, route, target, holder.headers)
    assert response.status_code < 400, response.text


@pytest.mark.parametrize("route", ROUTES, ids=IDS)
async def test_a_user_without_the_key_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, route
) -> None:
    other_keys = tuple(key for key in NEW_KEYS if key != route[3])
    holder = await _holder(db_async, *other_keys)
    target = await _target(db_async)
    response = await _call(async_client, route, target, holder.headers)
    assert response.status_code == 403, response.text


@pytest.mark.parametrize("route", ROUTES, ids=IDS)
async def test_a_holder_without_an_mfa_session_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, route
) -> None:
    holder = await _holder(db_async, route[3], mfa=False)
    target = await _target(db_async)
    response = await _call(async_client, route, target, holder.headers)
    assert response.status_code == 403, response.text


async def test_a_superuser_without_an_mfa_session_cannot_resend(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Resend asked a superuser for an authenticator and an MFA session before: still."""
    admin = await make_admin(db_async, app_name=PORTAL, mfa=False)
    target = await _target(db_async)
    response = await _call(async_client, ROUTES[3], target, admin.headers)
    assert response.status_code == 403, response.text


@pytest.mark.parametrize("route", SUPERUSER_ROUTES, ids=SUPERUSER_IDS)
async def test_a_superuser_without_a_step_up_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, route
) -> None:
    admin = await make_admin(db_async, app_name=PORTAL, stepped_up=False)
    target = await _target(db_async)
    response = await _call(async_client, route, target, admin.headers)
    assert _step_up_required(response), response.text


@pytest.mark.parametrize("route", SUPERUSER_ROUTES, ids=SUPERUSER_IDS)
async def test_a_superuser_without_an_mfa_session_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, route
) -> None:
    admin = await make_admin(db_async, app_name=PORTAL, mfa=False, stepped_up=True)
    target = await _target(db_async)
    response = await _call(async_client, route, target, admin.headers)
    assert response.status_code == 403, response.text


@pytest.mark.parametrize("route", SUPERUSER_ROUTES, ids=SUPERUSER_IDS)
async def test_a_step_up_on_the_console_session_also_counts(
    async_client: httpx.AsyncClient, db_async: AsyncSession, route
) -> None:
    admin = await make_admin(db_async, app_name="barrels-admin", stepped_up=True)
    target = await _target(db_async)
    response = await _call(async_client, route, target, admin.headers)
    assert response.status_code < 400, response.text


@pytest.mark.parametrize("route", SUPERUSER_ROUTES, ids=SUPERUSER_IDS)
async def test_a_step_up_on_another_apps_session_does_not_count(
    async_client: httpx.AsyncClient, db_async: AsyncSession, route
) -> None:
    admin = await make_admin(db_async, app_name="hr", stepped_up=True)
    target = await _target(db_async)
    response = await _call(async_client, route, target, admin.headers)
    assert _step_up_required(response), response.text


@pytest.mark.parametrize("route", SUPERUSER_ROUTES, ids=SUPERUSER_IDS)
async def test_a_holder_of_every_delegated_key_cannot_issue_or_vouch(
    async_client: httpx.AsyncClient, db_async: AsyncSession, route
) -> None:
    holder = await _holder(db_async, *NEW_KEYS, stepped_up=True)
    target = await _target(db_async)
    response = await _call(async_client, route, target, holder.headers)
    assert response.status_code == 403, response.text
    assert not _step_up_required(response)


async def test_creating_an_account_never_sets_or_reveals_a_password(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    holder = await _holder(db_async, NEW_KEYS[0], NEW_KEYS[1])
    response = await async_client.post(
        f"{BASE}/accounts", headers=holder.headers, json=ACCOUNT
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert not {key for key in body if "password" in key or "token" in key}
    created = await db_async.scalar(select(User).where(User.email == ACCOUNT["email"]))
    assert created is not None
    assert created.password_setup_pending is True
    assert created.roles == []
    # With only the create and read keys there is no link to open.
    status = await async_client.get(f"{BASE}/{created.id}", headers=holder.headers)
    assert status.status_code == 200
    assert "activation_url" not in status.text


def _token(response: httpx.Response) -> str:
    assert response.status_code == 201, response.text
    return parse_qs(urlparse(response.json()["activation_url"]).fragment)["token"][0]


async def test_a_superuser_issued_link_still_works(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async, app_name=PORTAL, stepped_up=True)
    target = await _target(db_async)
    token = _token(
        await _call(async_client, SUPERUSER_ROUTES[0], target, admin.headers)
    )
    done = await async_client.post(
        f"{BASE}/activate",
        json={"token": token, "new_password": "My-new-password-123!"},
    )
    assert done.status_code == 200, done.text


async def test_a_link_stops_working_when_the_issuer_is_no_longer_a_superuser(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async, app_name=PORTAL, stepped_up=True)
    target = await _target(db_async)
    token = _token(
        await _call(async_client, SUPERUSER_ROUTES[0], target, admin.headers)
    )
    admin.user.is_superuser = False
    await db_async.commit()
    refused = await async_client.post(
        f"{BASE}/activate",
        json={"token": token, "new_password": "My-new-password-123!"},
    )
    assert refused.status_code == 400, refused.text


# PATCH /auth/users/{id}: CMS access (deactivation stays superuser-only).


async def _manager_and_report(db: AsyncSession, *keys: str, stepped_up: bool = True):
    """A department manager (user.manage in scope, a GMS portal session) and a report."""
    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db)
    manager = await make_admin(
        db, app_name=PORTAL, superuser=False, stepped_up=stepped_up
    )
    role = await db.scalar(select(Role).where(Role.name == "department-manager"))
    assert role is not None
    department = await make_department(db, f"keys-{uuid.uuid4().hex[:8]}")
    target = await make_user(db)
    await make_employee(db, user=manager.user, department_id=department.id)
    await make_employee(db, user=target, department_id=department.id)
    await assign_role(
        db,
        user=manager.user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )
    if keys:
        extra, _ = await make_role_with_permission(db, *keys)
        await db.refresh(manager.user, attribute_names=["roles"])
        manager.user.roles.append(extra)
        await db.commit()
    return manager, target


async def _patch(client: httpx.AsyncClient, target, headers, body: dict):
    return await client.patch(
        f"/api/v1/auth/users/{target.id}", headers=headers, json=body
    )


@pytest.mark.parametrize("grant", ["cms_access", "cms_signal_access"])
async def test_a_manager_without_the_cms_key_cannot_assign_cms_access(
    async_client: httpx.AsyncClient, db_async: AsyncSession, grant: str
) -> None:
    manager, target = await _manager_and_report(db_async)
    response = await _patch(async_client, target, manager.headers, {grant: "writer"})
    assert response.status_code == 403, response.text


@pytest.mark.parametrize("grant", ["cms_access", "cms_signal_access"])
async def test_a_holder_of_the_cms_key_assigns_cms_access_with_a_step_up(
    async_client: httpx.AsyncClient, db_async: AsyncSession, grant: str
) -> None:
    manager, target = await _manager_and_report(db_async, "cms.access.assign")
    response = await _patch(async_client, target, manager.headers, {grant: "writer"})
    assert response.status_code == 200, response.text
    assert response.json()[grant] == "writer"


@pytest.mark.parametrize("grant", ["cms_access", "cms_signal_access"])
async def test_a_holder_of_the_cms_key_is_asked_for_a_step_up(
    async_client: httpx.AsyncClient, db_async: AsyncSession, grant: str
) -> None:
    manager, target = await _manager_and_report(
        db_async, "cms.access.assign", stepped_up=False
    )
    response = await _patch(async_client, target, manager.headers, {grant: "writer"})
    assert _step_up_required(response), response.text


@pytest.mark.parametrize(
    "body",
    [
        {"is_active": True},
        {"is_active": False},
        {"email": "moved@example.com"},
        {"password": "a-long-enough-pass-1"},
        {"username": "moved-name"},
        {"is_superuser": False},
        {"is_active": False, "email": "moved@example.com"},
    ],
)
async def test_the_keys_never_open_the_superuser_only_fields(
    async_client: httpx.AsyncClient, db_async: AsyncSession, body: dict
) -> None:
    manager, target = await _manager_and_report(
        db_async, "cms.access.assign", "user.accounts.deactivate"
    )
    response = await _patch(async_client, target, manager.headers, body)
    assert response.status_code == 403, response.text


async def test_a_superuser_still_deactivates_and_assigns_cms_access(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async, app_name=PORTAL, stepped_up=True)
    target = await make_user(db_async)
    for body in ({"cms_access": "writer"}, {"is_active": False}):
        response = await _patch(async_client, target, admin.headers, body)
        assert response.status_code == 200, response.text


# The keys cannot be reached by a role bundle a non-superuser can hand out.


async def test_the_new_keys_are_elevated_and_in_no_default_role() -> None:
    for key in NEW_KEYS:
        assert key in ALL_PERMISSION_KEYS
        assert key in TWO_STEP_PERMISSION_KEYS
        for role, (_, role_keys) in DEFAULT_ROLES.items():
            assert key not in role_keys, (key, role)


async def test_a_staff_role_carrying_a_new_key_is_not_delegatable() -> None:
    """Delegated grants only hand out the ordinary ``staff`` role as the seed defines it."""
    from src.auth.models import Permission

    role = Role(name="staff")
    role.permissions = [Permission(key=key) for key in NEW_KEYS]
    assert not ordinary_role(role)
