"""Account onboarding and deactivation behind global keys (#3424 slice 2).

The onboarding routes and two ``PATCH /auth/users/{id}`` fields were superuser-only.
Each action now has an elevated global key that a superuser holds implicitly and no
default role holds. A holder who is not a superuser needs an MFA-passed session; issue and
vouch also need a fresh step-up on the console or GMS portal session.
"""

import uuid
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.delegation import ordinary_role
from src.auth.models import Role, RoleAssignmentScope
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
    "user.activation.issue",
    "user.activation.revoke",
    "user.activation.vouch",
    "user.verification.resend",
    "cms.access.assign",
)
STEP_UP_KEYS = ("user.activation.issue", "user.activation.vouch")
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
    (
        "issue",
        "POST",
        BASE + "/{id}/activation",
        NEW_KEYS[2],
        {"identity_confirmed": True},
    ),
    ("revoke", "DELETE", BASE + "/{id}/activation", NEW_KEYS[3], None),
    (
        "vouch",
        "POST",
        BASE + "/{id}/admin-activate",
        NEW_KEYS[4],
        {"reason": REASON, "expected_email": "{email}"},
    ),
    (
        "resend",
        "POST",
        BASE + "/{id}/resend-verification",
        NEW_KEYS[5],
        {"reason": REASON},
    ),
)
IDS = [route[0] for route in ROUTES]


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


@pytest.mark.parametrize("route", ROUTES, ids=IDS)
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
    holder = await _holder(db_async, route[3])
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
    assert not _step_up_required(response)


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
    route = ROUTES[5]
    response = await _call(async_client, route, target, admin.headers)
    assert response.status_code == 403, response.text


@pytest.mark.parametrize("key", STEP_UP_KEYS)
async def test_issue_and_vouch_need_a_fresh_step_up(
    async_client: httpx.AsyncClient, db_async: AsyncSession, key: str
) -> None:
    route = next(r for r in ROUTES if r[3] == key)
    holder = await _holder(db_async, key, stepped_up=False)
    superuser = await make_admin(db_async, app_name=PORTAL)
    target = await _target(db_async)
    for headers in (holder.headers, superuser.headers):
        response = await _call(async_client, route, target, headers)
        assert _step_up_required(response), response.text


@pytest.mark.parametrize("key", STEP_UP_KEYS)
async def test_a_step_up_on_the_console_session_also_counts(
    async_client: httpx.AsyncClient, db_async: AsyncSession, key: str
) -> None:
    route = next(r for r in ROUTES if r[3] == key)
    holder = await _holder(db_async, key, app_name="barrels-admin")
    target = await _target(db_async)
    response = await _call(async_client, route, target, holder.headers)
    assert response.status_code < 400, response.text


@pytest.mark.parametrize("key", STEP_UP_KEYS)
async def test_a_step_up_on_another_apps_session_does_not_count(
    async_client: httpx.AsyncClient, db_async: AsyncSession, key: str
) -> None:
    route = next(r for r in ROUTES if r[3] == key)
    holder = await _holder(db_async, key, app_name="hr")
    target = await _target(db_async)
    response = await _call(async_client, route, target, holder.headers)
    assert _step_up_required(response), response.text


async def test_the_other_keys_never_ask_for_a_step_up(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    for route in ROUTES:
        if route[3] in STEP_UP_KEYS:
            continue
        holder = await _holder(db_async, route[3], stepped_up=False)
        target = await _target(db_async)
        response = await _call(async_client, route, target, holder.headers)
        assert response.status_code < 400, (route[0], response.text)


async def test_the_read_key_does_not_open_the_vouch_result_for_a_voucher(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """A voucher without the read key still gets the result of the vouch."""
    route = ROUTES[4]
    holder = await _holder(db_async, route[3])
    target = await _target(db_async)
    response = await _call(async_client, route, target, holder.headers)
    assert response.status_code == 200, response.text
    read = await _call(async_client, ROUTES[1], target, holder.headers)
    assert read.status_code == 403


async def test_a_holder_cannot_issue_a_link_for_a_privileged_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """The link lets whoever holds it set the password: never for an account above the
    holder's own access."""
    route = ROUTES[2]
    holder = await _holder(db_async, route[3])
    target = await _target(db_async)
    role, _ = await make_role_with_permission(db_async, "user.activation.vouch")
    await db_async.refresh(target, attribute_names=["roles"])
    target.roles.append(role)
    await db_async.commit()
    response = await _call(async_client, route, target, holder.headers)
    assert response.status_code == 403, response.text
    superuser = await make_admin(db_async, app_name=PORTAL, stepped_up=True)
    allowed = await _call(async_client, route, target, superuser.headers)
    assert allowed.status_code == 201, allowed.text


def _token(response: httpx.Response) -> str:
    assert response.status_code == 201, response.text
    return parse_qs(urlparse(response.json()["activation_url"]).fragment)["token"][0]


async def test_a_link_stops_working_when_the_issuer_loses_the_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    route = ROUTES[2]
    holder = await _holder(db_async, route[3])
    target = await _target(db_async)
    kept = _token(await _call(async_client, route, target, holder.headers))
    await db_async.refresh(holder.user, attribute_names=["roles"])
    holder.user.roles = []
    await db_async.commit()
    refused = await async_client.post(
        f"{BASE}/activate", json={"token": kept, "new_password": "My-new-password-123!"}
    )
    assert refused.status_code == 400, refused.text


async def test_a_link_still_works_while_the_issuer_holds_the_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    route = ROUTES[2]
    holder = await _holder(db_async, route[3])
    target = await _target(db_async)
    token = _token(await _call(async_client, route, target, holder.headers))
    done = await async_client.post(
        f"{BASE}/activate",
        json={"token": token, "new_password": "My-new-password-123!"},
    )
    assert done.status_code == 200, done.text


async def test_a_superuser_issued_link_still_works(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async, app_name=PORTAL, stepped_up=True)
    target = await _target(db_async)
    token = _token(await _call(async_client, ROUTES[2], target, admin.headers))
    done = await async_client.post(
        f"{BASE}/activate",
        json={"token": token, "new_password": "My-new-password-123!"},
    )
    assert done.status_code == 200, done.text


# PATCH /auth/users/{id}: deactivate and CMS access.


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


async def test_a_manager_without_the_cms_key_cannot_assign_cms_access(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    manager, target = await _manager_and_report(db_async)
    response = await _patch(
        async_client, target, manager.headers, {"cms_access": "writer"}
    )
    assert response.status_code == 403, response.text


async def test_a_holder_of_the_cms_key_assigns_cms_access_with_a_step_up(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    manager, target = await _manager_and_report(db_async, "cms.access.assign")
    response = await _patch(
        async_client, target, manager.headers, {"cms_access": "writer"}
    )
    assert response.status_code == 200, response.text
    assert response.json()["cms_access"] == "writer"


async def test_a_holder_of_the_cms_key_is_asked_for_a_step_up(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    manager, target = await _manager_and_report(
        db_async, "cms.access.assign", stepped_up=False
    )
    response = await _patch(
        async_client, target, manager.headers, {"cms_access": "writer"}
    )
    assert _step_up_required(response), response.text


@pytest.mark.parametrize(
    "body",
    [
        {"is_active": True},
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


async def test_deactivating_needs_the_deactivate_key_in_scope(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    stranger = await _holder(db_async, "user.manage", "user.accounts.deactivate")
    target = await make_user(db_async)
    response = await _patch(
        async_client, target, stranger.headers, {"is_active": False}
    )
    assert response.status_code == 403, response.text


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
