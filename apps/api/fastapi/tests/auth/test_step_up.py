"""Step-up verification for high-impact admin actions (ADR-0070 section 3).

``POST /auth/sessions/me/step-up`` takes an authenticator code on a ``barrels-admin``
session that already passed two-step sign-in and stamps ``session.step_up_verified_at``.
``require_step_up`` (through ``StepUpAdminUser`` and the inline checks) refuses a missing
or stale stamp with 403 ``code="step_up_required"``. Lockouts use fakeredis, so no Redis
is needed.
"""

import inspect
import re
import uuid
from datetime import UTC, timedelta
from typing import Any

import pyotp
import pytest
from cryptography.fernet import Fernet
from fakeredis import FakeAsyncRedis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import service, step_up, totp
from src.auth.account_security import new_recovery_codes
from src.auth.config import auth_settings
from src.auth.lockout import factor_lockout, login_lockout
from src.auth.models import Permission, Role, User
from src.auth.models import Session as LoginSession
from src.auth.utils import create_access_token
from src.janitorial.dependencies import get_session as get_janitorial_session
from src.janitorial.exceptions import CatalogueUnavailableError
from src.rate_limit import limiter
from src.utils.datetime import utc_now
from tests.factories import (
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)
from tests.totp_codes import wrong_authenticator_code

pytestmark = pytest.mark.real_step_up

STEP_UP = "/api/v1/auth/sessions/me/step-up"
ADMIN_APP = "barrels-admin"


@pytest.fixture(autouse=True)
def setup(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(limiter, "enabled", False)
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "disabled")
    for lock in (login_lockout, factor_lockout):
        monkeypatch.setattr(lock, "_client", FakeAsyncRedis(decode_responses=True))
        monkeypatch.setattr(lock, "_enabled", True)


@pytest.fixture(autouse=True)
def no_janitorial_database(monkeypatch: pytest.MonkeyPatch) -> None:
    """These requests may write, and a developer's settings can name a real database."""
    from src.main import app

    async def unavailable() -> None:
        raise CatalogueUnavailableError()

    monkeypatch.setitem(app.dependency_overrides, get_janitorial_session, unavailable)


class Admin:
    def __init__(self, user: User, secret: str, row: LoginSession, token: str) -> None:
        self.user = user
        self.secret = secret
        self.row = row
        self.headers = {"Authorization": f"Bearer {token}"}

    def code(self) -> str:
        return pyotp.TOTP(self.secret).now()


async def make_admin(
    db: AsyncSession,
    *,
    app_name: str | None = ADMIN_APP,
    mfa: bool = True,
    superuser: bool = True,
    stepped_up: bool = False,
) -> Admin:
    user = await make_user(db, superuser=superuser)
    secret = pyotp.random_base32()
    user.totp_secret = totp.encrypt_secret(secret)
    user.totp_enabled = True
    db.add(user)
    await db.commit()
    row, _ = await service.create_session(
        session=db,
        user=user,
        client_type="web",
        app_name=app_name,
        mfa_verified_at=utc_now() if mfa else None,
        step_up_verified_at=utc_now().replace(tzinfo=UTC) if stepped_up else None,
    )
    token, _ = service.issue_access_token_for_user(
        user=user,
        expires_delta=service.get_session_access_token_expires_delta(),
        db_session=row,
    )
    return Admin(user, secret, row, token)


async def stamp(db: AsyncSession, admin: Admin) -> object:
    await db.refresh(admin.row)
    return admin.row.step_up_verified_at


async def audit_actions(db: AsyncSession, user: User) -> list[str]:
    rows = await db.scalars(
        select(AuditEntry.action).where(
            AuditEntry.record_type == "account_security",
            AuditEntry.record_id == str(user.id),
        )
    )
    return list(rows)


# --- the endpoint ----------------------------------------------------------


async def test_a_right_code_stamps_the_session_and_is_audited(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async)
    assert await stamp(db_async, admin) is None
    response = await async_client.post(
        STEP_UP, json={"code": admin.code()}, headers=admin.headers
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["step_up_verified_at"]
    assert body["expires_at"]
    assert await stamp(db_async, admin) is not None
    assert "step_up" in await audit_actions(db_async, admin.user)
    entry = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.action == "step_up",
                AuditEntry.record_id == str(admin.user.id),
            )
        )
    ).one()
    assert (ADMIN_APP, "app") in [(c["new"], c["field"]) for c in entry.changes]


async def test_a_wrong_code_is_refused_counted_and_audited(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async)
    response = await async_client.post(
        STEP_UP,
        json={"code": wrong_authenticator_code(admin.secret)},
        headers=admin.headers,
    )
    assert response.status_code == 400
    assert await stamp(db_async, admin) is None
    assert "step_up_failed" in await audit_actions(db_async, admin.user)
    key = factor_lockout._fail_key(str(admin.user.id))
    assert await factor_lockout._client.get(key) == "1"


async def test_a_recovery_code_is_refused_and_not_consumed(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async)
    codes = await new_recovery_codes(
        db_async, admin.user, "password123", pyotp.TOTP(admin.secret).now()
    )
    response = await async_client.post(
        STEP_UP, json={"code": codes[0]}, headers=admin.headers
    )
    # Too long for the field (422), or the right length and not a TOTP code (400).
    assert response.status_code in (400, 422)
    await async_client.post(STEP_UP, json={"code": codes[0][:6]}, headers=admin.headers)
    assert await stamp(db_async, admin) is None
    await db_async.refresh(admin.user)
    assert len(admin.user.mfa_recovery_hashes) == len(codes)


async def test_a_session_without_two_step_sign_in_is_refused(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async, mfa=False)
    response = await async_client.post(
        STEP_UP, json={"code": admin.code()}, headers=admin.headers
    )
    assert response.status_code == 403
    assert await stamp(db_async, admin) is None


@pytest.mark.parametrize("app_name", [None, "auth"])
async def test_a_non_admin_session_is_refused(
    async_client, db_async: AsyncSession, app_name: str | None
) -> None:
    admin = await make_admin(db_async, app_name=app_name)
    response = await async_client.post(
        STEP_UP, json={"code": admin.code()}, headers=admin.headers
    )
    assert response.status_code == 403
    assert await stamp(db_async, admin) is None


async def test_an_hr_session_steps_up_with_its_own_code_and_a_stamp_stays_in_its_app(
    async_client, db_async: AsyncSession
) -> None:
    """Barrels HR sessions step up where they read pay (#3934); the stamp is the HR
    session's alone, so it never stands for a console session and back."""
    hr = await make_admin(db_async, app_name="hr", superuser=False)
    portal = await make_admin(db_async, app_name="gaa-admin", superuser=False)
    assert (
        await async_client.post(
            STEP_UP, json={"code": portal.code()}, headers=portal.headers
        )
    ).status_code == 200
    # The portal's stamp never stands for the admin console.
    with pytest.raises(Exception, match="Sign in again") as portal_caught:
        await step_up.require_step_up(
            db_async, portal.user, portal.headers["Authorization"][7:]
        )
    assert getattr(portal_caught.value, "status_code", None) == 403
    assert await stamp(db_async, hr) is None
    with pytest.raises(step_up.StepUpRequiredError):
        await step_up.require_step_up(
            db_async, hr.user, hr.headers["Authorization"][7:], app_key="hr"
        )
    response = await async_client.post(
        STEP_UP, json={"code": hr.code()}, headers=hr.headers
    )
    assert response.status_code == 200, response.text
    assert await stamp(db_async, hr) is not None
    await step_up.require_step_up(
        db_async, hr.user, hr.headers["Authorization"][7:], app_key="hr"
    )
    with pytest.raises(Exception, match="Sign in again") as caught:
        await step_up.require_step_up(
            db_async, hr.user, hr.headers["Authorization"][7:]
        )
    assert getattr(caught.value, "status_code", None) == 403


@pytest.mark.parametrize("app_key", ["ops", None])
async def test_an_operations_stamp_opens_only_what_asks_for_it(
    db_async: AsyncSession, app_key: str | None
) -> None:
    """A staff token names no app, so ``None`` is what real callers pass (#5225)."""
    ops = await make_admin(db_async, app_name="ops", stepped_up=True)
    token = ops.headers["Authorization"][7:]
    for refused in (
        step_up.require_step_up(db_async, ops.user, token, app_key=app_key),
        step_up.require_step_up_on_console(db_async, ops.user, token),
        step_up.require_step_up_on_portal(db_async, ops.user, token),
        step_up.require_step_up_on_console(
            db_async, ops.user, token, console_only=True, include_ops=True
        ),
    ):
        with pytest.raises(step_up.StepUpRequiredError):
            await refused
    await step_up.require_step_up_on_console(
        db_async, ops.user, token, include_ops=True
    )


@pytest.mark.usefixtures("db_async")
async def test_the_endpoint_needs_a_sign_in(async_client) -> None:
    response = await async_client.post(STEP_UP, json={"code": "123456"})
    assert response.status_code == 401


async def test_repeated_wrong_codes_lock_the_account_even_for_the_right_one(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async)
    for _ in range(auth_settings.LOGIN_MAX_FAILED_ATTEMPTS):
        response = await async_client.post(
            STEP_UP,
            json={"code": wrong_authenticator_code(admin.secret)},
            headers=admin.headers,
        )
        assert response.status_code == 400
    locked = await async_client.post(
        STEP_UP, json={"code": admin.code()}, headers=admin.headers
    )
    assert locked.status_code == 429
    assert await stamp(db_async, admin) is None


async def test_a_right_code_clears_the_failure_count(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async)
    await async_client.post(
        STEP_UP,
        json={"code": wrong_authenticator_code(admin.secret)},
        headers=admin.headers,
    )
    await async_client.post(STEP_UP, json={"code": admin.code()}, headers=admin.headers)
    key = factor_lockout._fail_key(str(admin.user.id))
    assert await factor_lockout._client.get(key) is None


# --- the dependency and the window -----------------------------------------


async def test_require_step_up_refuses_a_missing_stamp(db_async: AsyncSession) -> None:
    admin = await make_admin(db_async)
    with pytest.raises(step_up.StepUpRequiredError) as caught:
        await step_up.require_step_up(
            db_async, admin.user, admin.headers["Authorization"][7:]
        )
    assert caught.value.status_code == 403
    assert caught.value.extra == {"code": "step_up_required"}


async def test_require_step_up_passes_inside_the_window_and_fails_after(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin = await make_admin(db_async, stepped_up=True)
    token = admin.headers["Authorization"][7:]
    minutes = auth_settings.AUTH_STEP_UP_MAX_AGE_MINUTES
    assert minutes == 10
    await step_up.require_step_up(db_async, admin.user, token)

    now = utc_now()
    monkeypatch.setattr(
        step_up, "utc_now", lambda: now + timedelta(minutes=minutes - 1)
    )
    await step_up.require_step_up(db_async, admin.user, token)

    monkeypatch.setattr(
        step_up, "utc_now", lambda: now + timedelta(minutes=minutes + 1)
    )
    with pytest.raises(step_up.StepUpRequiredError):
        await step_up.require_step_up(db_async, admin.user, token)


async def test_the_window_follows_the_setting(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin = await make_admin(db_async, stepped_up=True)
    token = admin.headers["Authorization"][7:]
    monkeypatch.setattr(auth_settings, "AUTH_STEP_UP_MAX_AGE_MINUTES", 1)
    later = utc_now() + timedelta(minutes=2)
    monkeypatch.setattr(step_up, "utc_now", lambda: later)
    with pytest.raises(step_up.StepUpRequiredError):
        await step_up.require_step_up(db_async, admin.user, token)


async def test_a_stepped_up_session_of_another_app_is_not_enough(
    db_async: AsyncSession,
) -> None:
    admin = await make_admin(db_async, app_name="auth", stepped_up=True)
    with pytest.raises(
        Exception, match="Sign in again with your authenticator or recovery code"
    ) as caught:
        await step_up.require_step_up(
            db_async, admin.user, admin.headers["Authorization"][7:]
        )
    assert getattr(caught.value, "status_code", None) == 403


async def test_a_rotated_session_keeps_the_stamp_and_the_window(
    db_async: AsyncSession,
) -> None:
    admin = await make_admin(db_async, stepped_up=True)
    new_row, _ = await service.rotate_session(
        session=db_async, db_session=admin.row, user=admin.user
    )
    await db_async.refresh(admin.row)
    assert new_row.step_up_verified_at is not None
    assert new_row.step_up_verified_at == admin.row.step_up_verified_at


async def test_a_new_sign_in_starts_without_a_step_up(db_async: AsyncSession) -> None:
    admin = await make_admin(db_async)
    row, _ = await service.create_session(
        session=db_async, user=admin.user, app_name=ADMIN_APP, mfa_verified_at=utc_now()
    )
    assert row.step_up_verified_at is None


# --- the protected routes --------------------------------------------------

ID = uuid.UUID(int=1)
ORG = "org_00000000000000000000000000000001"
REASON = "Checked with the business"
ROUTES = [
    ("POST", "/api/v1/subscriptions/admin/app-open/hr", {"dry_run": True}),
    ("POST", "/api/v1/feature-flags/admin", {"key": "x"}),
    ("PATCH", f"/api/v1/feature-flags/admin/{ID}", {}),
    ("DELETE", f"/api/v1/feature-flags/admin/{ID}", None),
    ("PUT", "/api/v1/hr/setup/product-access/marine", {"grade_ids": []}),
    (
        "POST",
        "/api/v1/auth/superuser-invitations",
        {"email": "a@b.co", "reason": "x" * 12},
    ),
    ("POST", f"/api/v1/auth/superuser-invitations/{ID}/revoke", None),
    ("POST", f"/api/v1/organisations/admin/api-keys/{ID}/revoke", None),
    (
        "POST",
        "/api/v1/organisations/admin/push-agents/pairing-codes",
        {"organisation_id": "o", "label": "Terminal"},
    ),
    (
        "POST",
        f"/api/v1/organisations/admin/push-agents/pairing-codes/{ID}/cancel",
        None,
    ),
    ("POST", f"/api/v1/organisations/admin/push-agents/{ID}/revoke", None),
    (
        "POST",
        f"/api/v1/organisations/admin/join-requests/{ID}/decision",
        {"accept": False},
    ),
    (
        "POST",
        "/api/v1/organisations/admin/sites",
        {"organisation_id": "o", "key": "k", "name": "N", "turnstile_secret": "s"},
    ),
    ("PATCH", f"/api/v1/organisations/admin/sites/{ID}", {"turnstile_secret": "s"}),
    (
        "POST",
        "/api/v1/auth/permissions",
        {"action": "read", "entity": "thing", "access": "own"},
    ),
    ("POST", "/api/v1/auth/roles", {"name": "r"}),
    ("PATCH", f"/api/v1/auth/roles/{ID}", {}),
    ("DELETE", f"/api/v1/auth/roles/{ID}", None),
    ("PUT", f"/api/v1/hr/setup/roles/{ID}", {"permission_keys": []}),
    ("PUT", "/api/v1/hr/setup/job-roles/missing", {}),
    ("POST", "/api/v1/hr/setup/job-roles/starter", {"department_id": "missing"}),
    (
        "POST",
        f"/api/v1/hr/setup/staff/{ID}/job-roles",
        {"grade_id": "missing", "revision": "none"},
    ),
    (
        "PATCH",
        f"/api/v1/auth/admin/people/{ID}/username",
        {"username": "new.name", "reason": REASON},
    ),
    (
        "PUT",
        f"/api/v1/auth/admin/people/{ID}/date-of-birth",
        {"date_of_birth": "1990-01-01", "reason": REASON},
    ),
    ("GET", f"/api/v1/auth/admin/people/{ID}/date-of-birth", None),
    ("POST", "/api/v1/payments/admin/payouts", {}),
    ("POST", f"/api/v1/payments/admin/connect/accounts/{ID}/platform-fee", {}),
    ("POST", f"/api/v1/payments/admin/merchant-accounts/{ID}/wipay/live-approval", {}),
    ("POST", "/api/v1/auth/admin/roles", {"name": "r"}),
    ("PATCH", f"/api/v1/auth/admin/roles/{ID}", {}),
    ("DELETE", f"/api/v1/auth/admin/roles/{ID}", None),
    (
        "POST",
        "/api/v1/auth/admin/organisations/gaa/first-hr-admin",
        {"user_id": str(ID)},
    ),
    ("POST", "/api/v1/auth/admin/role-assignments", {}),
    ("DELETE", f"/api/v1/auth/admin/role-assignments/{ID}", None),
    ("PUT", f"/api/v1/auth/admin/people/{ID}/roles/{ID}", None),
    ("DELETE", f"/api/v1/auth/admin/people/{ID}/roles/{ID}", None),
    ("POST", "/api/v1/auth/role-assignments", {}),
    ("PATCH", f"/api/v1/auth/role-assignments/{ID}", {}),
    ("DELETE", f"/api/v1/auth/role-assignments/{ID}", None),
    # The staff screens' role grant and sign-in link (#2274).
    (
        "POST",
        "/api/v1/hr/org/staff",
        {
            "email": "a@b.co",
            "department_id": "d",
            "grade_id": "g",
            "role_ids": [str(ID)],
        },
    ),
    (
        "POST",
        f"/api/v1/auth/onboarding/{ID}/sign-in-setup",
        {"identity_confirmed": True},
    ),
    # Who sees janitorial records, and an app switched on by approving its request.
    (
        "POST",
        "/api/v1/janitorial/grants",
        {"email": "a@b.co", "buildingIds": [1]},
    ),
    ("POST", f"/api/v1/janitorial/grants/{ID}/revoke", None),
    (
        "POST",
        "/api/v1/janitorial/contractors",
        {"name": "C", "organisationSlug": "c"},
    ),
    (
        "PUT",
        f"/api/v1/janitorial/contractors/{ID}/organisation",
        {"organisationSlug": "c", "expectedRevision": 1},
    ),
    (
        "POST",
        "/api/v1/janitorial/staff",
        {"email": "a@b.co", "contractorId": str(ID)},
    ),
    (
        "PUT",
        "/api/v1/janitorial/sites/1/client",
        {"organisationSlug": "c", "expectedRevision": 1},
    ),
    (
        "PUT",
        f"/api/v1/janitorial/sites/1/contractors/{ID}",
        {"startsOn": "2026-12-01"},
    ),
    (
        "POST",
        f"/api/v1/models/access-requests/{ID}/decision",
        {"decision": "approve"},
    ),
    # Organisation grants (ADR-0070 section 3, access rule): apps, sign-in state,
    # verification, members and Printix access.
    ("PUT", f"/api/v1/organisations/{ORG}/apps/bookings", {"enabled": True}),
    ("PATCH", f"/api/v1/organisations/{ORG}", {"status": "suspended"}),
    ("POST", f"/api/v1/organisations/{ORG}/verify", {"reason": REASON}),
    ("POST", f"/api/v1/organisations/{ORG}/unverify", {"reason": REASON}),
    (
        "POST",
        f"/api/v1/organisations/{ORG}/admin/members",
        {"email": "a@b.co", "role": "member", "reason": REASON},
    ),
    (
        "PATCH",
        f"/api/v1/organisations/{ORG}/admin/members/{ID}",
        {"role": "member", "reason": REASON},
    ),
    (
        "DELETE",
        f"/api/v1/organisations/{ORG}/admin/members/{ID}",
        {"reason": REASON},
    ),
    (
        "PUT",
        f"/api/v1/ticketing/admin/organisations/{ORG}/members/{ID}/access",
        {"access": "gate_lead", "reason": REASON},
    ),
    (
        "POST",
        f"/api/v1/ticketing/admin/organisations/{ORG}/members",
        {"email": "a@b.co", "access": "gate_lead", "reason": REASON},
    ),
    (
        "PUT",
        f"/api/v1/carpark/admin/organisations/{ORG}/members/{ID}/access",
        {"access": "attendant", "reason": REASON},
    ),
    (
        "POST",
        f"/api/v1/carpark/admin/organisations/{ORG}/members",
        {"email": "a@b.co", "access": "attendant", "reason": REASON},
    ),
    ("POST", f"/api/v1/admin/moderation/organisers/{ORG}/approve", {"reason": REASON}),
    ("PATCH", f"/api/v1/events/moderation/organisers/{ID}", {"verified": True}),
    (
        "POST",
        "/api/v1/ticketing/admin/events",
        {
            "name": "Gala",
            "event_date": "2030-01-01",
            "closes_at": "2030-01-01T23:00:00Z",
            "organisation_id": ORG,
        },
    ),
    ("POST", f"/api/v1/ticketing/admin/events/{ID}/pairings", {"gate": "A"}),
    (
        "POST",
        f"/api/v1/ticketing/admin/events/{ID}/organisation",
        {"organisation_id": None},
    ),
    ("PATCH", f"/api/v1/auth/users/{ID}", {"is_active": False}),
    ("PATCH", f"/api/v1/auth/users/{ID}", {"cms_access": "writer"}),
    ("PATCH", f"/api/v1/auth/users/{ID}", {"cms_signal_access": "writer"}),
    # Account onboarding (#3424 slice 2): issue and vouch hold a global key and step-up.
    ("POST", f"/api/v1/auth/onboarding/{ID}/activation", {"identity_confirmed": True}),
    (
        "POST",
        f"/api/v1/auth/onboarding/{ID}/admin-activate",
        {"reason": REASON, "expected_email": "a@b.co"},
    ),
    ("DELETE", f"/api/v1/auth/users/{ID}", None),
]


@pytest.mark.parametrize(("method", "path", "body"), ROUTES)
async def test_protected_route_answers_step_up_required(
    async_client, db_async: AsyncSession, method: str, path: str, body: object
) -> None:
    admin = await make_admin(db_async)
    response = await async_client.request(
        method, path, json=body, headers=admin.headers
    )
    assert response.status_code == 403, response.text
    assert response.json().get("code") == "step_up_required"


@pytest.mark.parametrize(("method", "path", "body"), ROUTES)
async def test_protected_route_gets_past_step_up_once_stepped_up(
    async_client, db_async: AsyncSession, method: str, path: str, body: object
) -> None:
    admin = await make_admin(db_async, stepped_up=True)
    response = await async_client.request(
        method, path, json=body, headers=admin.headers
    )
    assert response.json().get("code") != "step_up_required", response.text


async def test_site_update_without_a_secret_needs_no_step_up(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async)
    response = await async_client.patch(
        f"/api/v1/organisations/admin/sites/{ID}",
        json={"name": "Renamed"},
        headers=admin.headers,
    )
    assert response.json().get("code") != "step_up_required"


async def test_organisation_edit_without_a_status_needs_no_step_up(
    async_client, db_async: AsyncSession
) -> None:
    """Names, slugs and kinds are plain edits (ADR-0070 section 3, access rule)."""
    admin = await make_admin(db_async)
    response = await async_client.patch(
        f"/api/v1/organisations/{ORG}",
        json={"name": "Renamed"},
        headers=admin.headers,
    )
    assert response.json().get("code") != "step_up_required"
    assert response.status_code == 404, response.text


async def test_organisation_create_needs_no_step_up(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async)
    response = await async_client.post(
        "/api/v1/organisations",
        json={"name": "Plain Edits Ltd", "kind": "business"},
        headers=admin.headers,
    )
    assert response.status_code == 201, response.text


async def test_moderation_reject_needs_no_step_up(
    async_client, db_async: AsyncSession
) -> None:
    """A rejection keeps an organiser unverified: it grants nothing."""
    admin = await make_admin(db_async)
    response = await async_client.post(
        f"/api/v1/admin/moderation/organisers/{ORG}/reject",
        json={"reason": REASON},
        headers=admin.headers,
    )
    assert response.json().get("code") != "step_up_required"


async def test_a_step_up_lets_an_entitlement_change_through(
    async_client, db_async: AsyncSession
) -> None:
    from tests.organisations.support import make_org

    admin = await make_admin(db_async, stepped_up=True)
    organisation = await make_org(db_async, "Entitled Ltd")
    organisation_id = organisation.id
    response = await async_client.put(
        f"/api/v1/organisations/{organisation_id}/apps/bookings",
        json={"enabled": True},
        headers=admin.headers,
    )
    assert response.status_code == 200, response.text


async def test_a_stale_step_up_refuses_an_entitlement_change(
    async_client, db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin = await make_admin(db_async, stepped_up=True)
    monkeypatch.setattr(auth_settings, "AUTH_STEP_UP_MAX_AGE_MINUTES", 1)
    later = utc_now() + timedelta(minutes=2)
    monkeypatch.setattr(step_up, "utc_now", lambda: later)
    response = await async_client.put(
        f"/api/v1/organisations/{ORG}/apps/bookings",
        json={"enabled": True},
        headers=admin.headers,
    )
    assert response.status_code == 403, response.text
    assert response.json().get("code") == "step_up_required"


# Console routes (/auth/admin) use the full gate; this list is the shared role routes.
ROLE_WRITES = [
    r
    for r in ROUTES
    if ("/roles" in r[1] or "role-assignments" in r[1]) and "/auth/admin/" not in r[1]
]


# The account update and delete routes, called directly with any session (#2274 step 6).
USER_WRITES = [r for r in ROUTES if r[1].startswith("/api/v1/auth/users/")]


@pytest.mark.parametrize(("method", "path", "body"), ROLE_WRITES)
async def test_gms_portal_session_needs_step_up_for_role_writes(
    async_client, db_async: AsyncSession, method: str, path: str, body: object
) -> None:
    # #4203: the portal's own session is no longer exempt; its screens prompt.
    admin = await make_admin(db_async, app_name="gaa-admin")
    response = await async_client.request(
        method, path, json=body, headers=admin.headers
    )
    assert _needs_step_up(response), response.text


@pytest.mark.parametrize(
    ("method", "path", "body"),
    # Janitor's own are in tests/janitorial/test_access_recent_code.py.
    [r for r in ROUTES if not r[1].startswith("/api/v1/janitorial/")],
)
async def test_no_other_gated_route_takes_an_operations_code(
    async_client, db_async: AsyncSession, method: str, path: str, body: object
) -> None:
    ops = await make_admin(db_async, app_name="ops", stepped_up=True)
    response = await async_client.request(method, path, json=body, headers=ops.headers)
    assert response.status_code == 403, response.text


@pytest.mark.parametrize(("method", "path", "body"), ROUTES)
async def test_no_gated_route_exempts_the_gms_portal_session(
    async_client, db_async: AsyncSession, method: str, path: str, body: object
) -> None:
    """Every gated route refuses a portal session with no fresh step-up (#2274 step 6):
    some take the portal's own step-up, the rest the admin console's only."""
    admin = await make_admin(db_async, app_name="gaa-admin")
    response = await async_client.request(
        method, path, json=body, headers=admin.headers
    )
    assert response.status_code == 403, response.text
    # Any other 403 would mean the gate never ran. This session passed two-step
    # sign-in, so only a route that takes the console's session alone sends it back.
    assert _needs_step_up(response) or response.json()["detail"].startswith(
        "Sign in again with your authenticator"
    ), response.text


async def test_gms_portal_session_keeps_role_writes_after_step_up(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async, app_name="gaa-admin", stepped_up=True)
    deleted = await async_client.delete(
        f"/api/v1/auth/roles/{ID}", headers=admin.headers
    )
    assert deleted.status_code == 404
    created = await async_client.post(
        "/api/v1/auth/roles",
        json={"name": f"r-{uuid.uuid4().hex[:8]}"},
        headers=admin.headers,
    )
    assert created.status_code == 201, created.text
    permissions = await async_client.put(
        f"/api/v1/hr/setup/roles/{ID}",
        json={"permission_keys": []},
        headers=admin.headers,
    )
    assert not _needs_step_up(permissions), permissions.text
    removed = await async_client.delete(
        f"/api/v1/auth/role-assignments/{ID}", headers=admin.headers
    )
    assert removed.status_code == 404, removed.text


async def test_gms_portal_step_up_stamp_is_read_from_its_own_session(
    async_client, db_async: AsyncSession
) -> None:
    """The stamp the prompt writes (``POST /auth/sessions/me/step-up``) opens the
    portal's role writes, and it is that session's own stamp."""
    admin = await make_admin(db_async, app_name="gaa-admin")
    url = f"/api/v1/auth/roles/{ID}"
    assert _needs_step_up(await async_client.delete(url, headers=admin.headers))
    stepped = await async_client.post(
        STEP_UP, json={"code": admin.code()}, headers=admin.headers
    )
    assert stepped.status_code == 200, stepped.text
    after = await async_client.delete(url, headers=admin.headers)
    assert after.status_code == 404, after.text


async def _session_headers(
    db: AsyncSession, kind: str, *, superuser: bool
) -> dict[str, str]:
    admin = await make_admin(
        db, app_name=None if kind == "sid-less" else kind, superuser=superuser
    )
    if kind != "sid-less":
        return admin.headers
    token = create_access_token(admin.user.id, expires_delta=timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.parametrize("kind", ["bookings", "events", "hr", "sid-less", "gaa-admin"])
@pytest.mark.parametrize(("method", "path", "body"), ROLE_WRITES + USER_WRITES)
async def test_superuser_on_other_apps_and_sid_less_tokens_needs_step_up(
    async_client,
    db_async: AsyncSession,
    kind: str,
    method: str,
    path: str,
    body: object,
) -> None:
    headers = await _session_headers(db_async, kind, superuser=True)
    response = await async_client.request(method, path, json=body, headers=headers)
    assert response.status_code == 403, response.text
    assert response.json().get("code") == "step_up_required"


@pytest.mark.parametrize("kind", ["hr", "sid-less"])
async def test_delegated_manager_is_never_asked_for_step_up(
    async_client, db_async: AsyncSession, kind: str
) -> None:
    # ADR-0070 section 6: delegated assignment (user.roles.assign, split from
    # user.manage in #3424) is unchanged.
    admin = await make_admin(
        db_async, app_name=None if kind == "sid-less" else kind, superuser=False
    )
    role = Role(name=f"UM_{uuid.uuid4().hex[:8].upper()}")
    role.permissions.append(
        Permission(
            key="user.roles.assign",
            action="assign",
            entity="user.roles",
            access="all",
            description="Grant ordinary staff roles",
        )
    )
    await db_async.refresh(admin.user, attribute_names=["roles"])
    admin.user.roles.append(role)
    db_async.add(role)
    db_async.add(admin.user)
    await db_async.commit()
    headers = admin.headers
    if kind == "sid-less":
        token = create_access_token(admin.user.id, expires_delta=timedelta(minutes=5))
        headers = {"Authorization": f"Bearer {token}"}
    response = await async_client.delete(
        f"/api/v1/auth/role-assignments/{ID}", headers=headers
    )
    assert response.status_code == 404, response.text


async def test_gms_portal_non_superuser_is_still_refused_role_writes(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async, app_name="gaa-admin", superuser=False)
    response = await async_client.delete(
        f"/api/v1/auth/roles/{ID}", headers=admin.headers
    )
    assert response.status_code == 403
    assert response.json().get("code") != "step_up_required"


def _template(path: str) -> str:
    return re.sub(r"\{[^}]*\}", "{}", path)


def _api_routes(routes: Any, prefix: str):
    """Every APIRoute with its full path, through ``include_router`` wrappers."""
    for route in routes:
        inner = getattr(route, "original_router", None)
        if inner is not None:
            yield from _api_routes(inner.routes, prefix + route.include_context.prefix)
        elif hasattr(route, "dependant") and "/printix/" not in prefix + route.path:
            # Hidden /printix aliases share their live route's dependencies (#2851).
            yield prefix + route.path, route


def _gate_names(dependant: object) -> set[str]:
    found: set[str] = set()
    call = getattr(dependant, "call", None)
    if call is not None:
        found.add(getattr(call, "__name__", ""))
        # ``require_global_permission`` returns a closure named ``dependency``: name it
        # by its factory so a route that was superuser-only and is now keyed (#3424)
        # still counts as a superuser route.
        if "require_global_permission." in getattr(call, "__qualname__", ""):
            found.add("require_global_permission")
    for sub in getattr(dependant, "dependencies", []):
        found |= _gate_names(sub)
    return found


def _gates_inline(route: Any) -> bool:
    """True when the endpoint itself calls ``step_up.require_step_up``."""
    try:
        source = inspect.getsource(route.endpoint)
    except OSError, TypeError:
        return False
    return (
        "step_up.require_step_up(" in source
        or "step_up.require_step_up_on_console(" in source
    )


def test_every_route_with_a_step_up_dependency_is_in_the_enforced_list() -> None:
    """A new route that uses the gate must be added to ROUTES, which the tests above
    check against the real gate (the conftest fixture otherwise opens it)."""
    from src.main import app

    gates = {
        "get_step_up_superuser",
        "require_console_step_up",
        "require_assignment_step_up",
        "require_holder_step_up",
        "require_portal_holder_step_up",
        "require_access_step_up",
        "require_contractor_step_up",
    }
    listed = [(m, p) for m, p, _ in ROUTES]
    gated = {
        (method, path)
        for path, route in _api_routes(app.routes, "")
        if _gate_names(route.dependant) & gates or _gates_inline(route)
        for method in route.methods or ()
    }
    assert gated, "no gated routes found"
    missing = [
        (method, path)
        for method, path in sorted(gated)
        if not any(
            method == m and re.fullmatch(re.sub(r"\{[^}]*\}", "[^/]+", path), p)
            for m, p in listed
        )
    ]
    assert missing == []


#: Every route ADR-0070 section 3 says needs step-up, as written down by hand. The
#: tests below check each one is a real route that uses the gate, so a route that
#: should be gated and is not fails here, not only a gated route missing from ROUTES.
ADR_SECTION_3_REQUIRED = [
    ("POST", "/api/v1/feature-flags/admin"),
    ("PATCH", "/api/v1/feature-flags/admin/{}"),
    ("DELETE", "/api/v1/feature-flags/admin/{}"),
    ("POST", "/api/v1/auth/superuser-invitations"),
    ("POST", "/api/v1/auth/superuser-invitations/{}/revoke"),
    ("POST", "/api/v1/organisations/admin/api-keys/{}/revoke"),
    ("POST", "/api/v1/organisations/admin/sites"),
    ("PATCH", "/api/v1/organisations/admin/sites/{}"),
    ("POST", "/api/v1/payments/admin/payouts"),
    ("POST", "/api/v1/payments/admin/connect/accounts/{}/platform-fee"),
    ("POST", "/api/v1/payments/admin/merchant-accounts/{}/{}/live-approval"),
    ("POST", "/api/v1/auth/admin/roles"),
    ("PATCH", "/api/v1/auth/admin/roles/{}"),
    ("DELETE", "/api/v1/auth/admin/roles/{}"),
    ("POST", "/api/v1/auth/admin/organisations/{}/first-hr-admin"),
    ("POST", "/api/v1/auth/admin/role-assignments"),
    ("DELETE", "/api/v1/auth/admin/role-assignments/{}"),
    ("PUT", "/api/v1/auth/admin/people/{}/roles/{}"),
    ("DELETE", "/api/v1/auth/admin/people/{}/roles/{}"),
    ("POST", "/api/v1/auth/permissions"),
    ("POST", "/api/v1/auth/roles"),
    ("PATCH", "/api/v1/auth/roles/{}"),
    ("DELETE", "/api/v1/auth/roles/{}"),
    ("PUT", "/api/v1/hr/setup/roles/{}"),
    ("PUT", "/api/v1/hr/setup/job-roles/{}"),
    ("POST", "/api/v1/hr/setup/job-roles/starter"),
    ("POST", "/api/v1/hr/setup/staff/{}/job-roles"),
    ("POST", "/api/v1/auth/role-assignments"),
    ("PATCH", "/api/v1/auth/role-assignments/{}"),
    ("DELETE", "/api/v1/auth/role-assignments/{}"),
    ("PUT", "/api/v1/organisations/{}/apps/{}"),
    ("PATCH", "/api/v1/organisations/{}"),
    ("POST", "/api/v1/organisations/{}/verify"),
    ("POST", "/api/v1/organisations/{}/unverify"),
    ("POST", "/api/v1/organisations/{}/admin/members"),
    ("PATCH", "/api/v1/organisations/{}/admin/members/{}"),
    ("DELETE", "/api/v1/organisations/{}/admin/members/{}"),
    ("PUT", "/api/v1/ticketing/admin/organisations/{}/members/{}/access"),
    ("POST", "/api/v1/ticketing/admin/organisations/{}/members"),
    ("PUT", "/api/v1/carpark/admin/organisations/{}/members/{}/access"),
    ("POST", "/api/v1/carpark/admin/organisations/{}/members"),
    ("POST", "/api/v1/admin/moderation/organisers/{}/approve"),
    ("PATCH", "/api/v1/events/moderation/organisers/{}"),
    ("POST", "/api/v1/ticketing/admin/events"),
    ("POST", "/api/v1/ticketing/admin/events/{}/pairings"),
    ("POST", "/api/v1/ticketing/admin/events/{}/organisation"),
    ("PATCH", "/api/v1/auth/users/{}"),
    ("DELETE", "/api/v1/auth/users/{}"),
    ("POST", "/api/v1/auth/onboarding/{}/activation"),
    ("POST", "/api/v1/auth/onboarding/{}/admin-activate"),
    ("POST", "/api/v1/auth/onboarding/{}/sign-in-setup"),
    ("POST", "/api/v1/hr/org/staff"),
    ("POST", "/api/v1/auth/access-reviews/{}"),
    ("PUT", "/api/v1/hr/setup/product-access/{}"),
    ("POST", "/api/v1/janitorial/grants"),
    ("POST", "/api/v1/janitorial/grants/{}/revoke"),
    ("POST", "/api/v1/janitorial/contractors"),
    ("PATCH", "/api/v1/janitorial/contractors/{}"),
    ("PUT", "/api/v1/janitorial/contractors/{}/organisation"),
    ("POST", "/api/v1/janitorial/staff"),
    ("PATCH", "/api/v1/janitorial/staff/{}"),
    ("PUT", "/api/v1/janitorial/sites/{}/client"),
    ("PUT", "/api/v1/janitorial/sites/{}/contractors/{}"),
    ("POST", "/api/v1/models/access-requests/{}/decision"),
]


#: Routes whose handler delegates the step-up call to a service function the source
#: scan cannot see. The tests at the end of this file exercise each one for real.
#: The janitorial ones ask only when access changes: tests/janitorial/test_access_recent_code.py.
GATED_IN_SERVICE = {
    ("POST", "/api/v1/auth/access-reviews/{}"),
    ("PATCH", "/api/v1/janitorial/contractors/{}"),
    ("PATCH", "/api/v1/janitorial/staff/{}"),
}


def _gated_routes() -> set[tuple[str, str]]:
    from src.main import app

    gates = {
        "get_step_up_superuser",
        "require_console_step_up",
        "require_assignment_step_up",
        "require_holder_step_up",
        "require_portal_holder_step_up",
        "require_access_step_up",
        "require_contractor_step_up",
    }
    return GATED_IN_SERVICE | {
        (method, _template(path))
        for path, route in _api_routes(app.routes, "")
        if _gate_names(route.dependant) & gates or _gates_inline(route)
        for method in route.methods or ()
    }


def test_every_route_the_adr_names_uses_the_gate() -> None:
    gated = _gated_routes()
    missing = [r for r in ADR_SECTION_3_REQUIRED if r not in gated]
    assert missing == []


def test_every_write_route_under_auth_admin_is_gated() -> None:
    from src.main import app

    gated = _gated_routes()
    writes = {
        (method, _template(path))
        for path, route in _api_routes(app.routes, "")
        if path.startswith("/api/v1/auth/admin/")
        for method in route.methods or ()
        if method not in {"GET", "HEAD", "OPTIONS"}
    }
    assert writes, "no /auth/admin write routes found"
    assert sorted(writes - gated) == []


async def _console_role(db: AsyncSession) -> Role:
    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db)
    role = await db.scalar(select(Role).where(Role.name == "console-staff"))
    assert role is not None
    return role


def _needs_step_up(response: Any) -> bool:
    return response.status_code == 403 and response.json().get("code") == (
        "step_up_required"
    )


async def test_hr_session_gives_and_ends_a_role_only_with_a_fresh_code(
    async_client, db_async: AsyncSession
) -> None:
    """Barrels HR gives and ends a person's role with a fresh code on its own session.
    It never reaches a console role, and editing what a role holds stays closed to it."""
    console = await _console_role(db_async)
    ordinary = Role(name=f"plain-{uuid.uuid4().hex[:8]}")
    db_async.add(ordinary)
    cold = await make_admin(db_async, app_name="hr")
    warm = await make_admin(db_async, app_name="hr", stepped_up=True)
    target = await make_user(db_async)
    await db_async.commit()
    department = await make_department(db_async, f"dept-{uuid.uuid4().hex[:8]}")
    await make_employee(db_async, user=target, department_id=department.id)

    def give(role: Role, admin):
        return async_client.post(
            "/api/v1/auth/role-assignments",
            json={"user_id": str(target.id), "role_id": str(role.id)},
            headers=admin.headers,
        )

    assert _needs_step_up(await give(ordinary, cold))
    assert _needs_step_up(await give(console, warm))

    given = await give(ordinary, warm)
    assert given.status_code == 201, given.text
    url = f"/api/v1/auth/role-assignments/{given.json()['id']}"
    change = {"scope": "SELF"}
    assert _needs_step_up(
        await async_client.patch(url, json=change, headers=cold.headers)
    )
    changed = await async_client.patch(url, json=change, headers=warm.headers)
    assert changed.status_code == 200, changed.text
    assert _needs_step_up(await async_client.delete(url, headers=cold.headers))
    assert (await async_client.delete(url, headers=warm.headers)).status_code == 204

    assert _needs_step_up(
        await async_client.patch(
            f"/api/v1/auth/roles/{ordinary.id}",
            json={"description": "x"},
            headers=warm.headers,
        )
    )


async def test_hr_session_never_changes_or_ends_a_held_console_role(
    async_client, db_async: AsyncSession
) -> None:
    from src.auth.models import RoleAssignmentScope, UserRoleAssignment

    console = await _console_role(db_async)
    admin = await make_admin(db_async, app_name="hr", stepped_up=True)
    target = await make_user(db_async)
    held = UserRoleAssignment(
        organisation_id="gaa",
        user_id=target.id,
        role_id=console.id,
        scope=RoleAssignmentScope.SELF,
    )
    db_async.add(held)
    await db_async.commit()
    url = f"/api/v1/auth/role-assignments/{held.id}"

    assert _needs_step_up(
        await async_client.patch(url, json={"scope": "SELF"}, headers=admin.headers)
    )
    assert _needs_step_up(await async_client.delete(url, headers=admin.headers))


async def test_gms_portal_session_gets_no_exemption_for_console_roles(
    async_client, db_async: AsyncSession
) -> None:
    """A stepped-up portal session can write ordinary roles (#4203), but not when the
    write names a console-* role or sets ``app.barrels-admin.access``: only the
    console's own step-up opens those."""
    from src.auth.models import RoleAssignmentScope, UserRoleAssignment

    console = await _console_role(db_async)
    ordinary = Role(name=f"plain-{uuid.uuid4().hex[:8]}")
    db_async.add(ordinary)
    admin = await make_admin(db_async, app_name="gaa-admin", stepped_up=True)
    target = await make_user(db_async)
    held = UserRoleAssignment(
        organisation_id="gaa",
        user_id=target.id,
        role_id=console.id,
        scope=RoleAssignmentScope.SELF,
    )
    db_async.add(held)
    await db_async.commit()
    h = admin.headers

    refused = [
        await async_client.post(
            "/api/v1/auth/role-assignments",
            json={"user_id": str(target.id), "role_id": str(console.id)},
            headers=h,
        ),
        await async_client.patch(
            f"/api/v1/auth/role-assignments/{held.id}",
            json={"scope": "SELF"},
            headers=h,
        ),
        await async_client.delete(
            f"/api/v1/auth/role-assignments/{held.id}", headers=h
        ),
        await async_client.post(
            "/api/v1/auth/roles", json={"name": "console-extra"}, headers=h
        ),
        await async_client.patch(
            f"/api/v1/auth/roles/{console.id}", json={"description": "x"}, headers=h
        ),
        await async_client.patch(
            f"/api/v1/auth/roles/{ordinary.id}",
            json={"name": "console-sneaky"},
            headers=h,
        ),
        await async_client.delete(f"/api/v1/auth/roles/{console.id}", headers=h),
        await async_client.put(
            f"/api/v1/hr/setup/roles/{console.id}",
            json={"permission_keys": []},
            headers=h,
        ),
        await async_client.put(
            f"/api/v1/hr/setup/roles/{ordinary.id}",
            json={"permission_keys": ["app.barrels-admin.access"]},
            headers=h,
        ),
    ]
    assert [r.status_code for r in refused] == [403] * len(refused)
    assert all(_needs_step_up(r) for r in refused), [r.text for r in refused]

    # The same stepped-up session still edits an ordinary role.
    allowed = [
        await async_client.patch(
            f"/api/v1/auth/roles/{ordinary.id}", json={"description": "ok"}, headers=h
        ),
        await async_client.put(
            f"/api/v1/hr/setup/roles/{ordinary.id}",
            json={"permission_keys": []},
            headers=h,
        ),
    ]
    assert [r.status_code for r in allowed] == [200, 200], [r.text for r in allowed]
    assert allowed[0].json()["description"] == "ok"


async def test_a_stepped_up_console_session_may_change_console_roles(
    async_client, db_async: AsyncSession
) -> None:
    console = await _console_role(db_async)
    admin = await make_admin(db_async, stepped_up=True)
    response = await async_client.patch(
        f"/api/v1/auth/roles/{console.id}",
        json={"description": "Console staff"},
        headers=admin.headers,
    )
    assert response.status_code == 200, response.text
    assert response.json()["description"] == "Console staff"


async def test_console_role_writes_through_the_legacy_routes_demand_step_up(
    async_client, db_async: AsyncSession
) -> None:
    """The legacy routes now write through the audited admin service (#2580, #2699).
    A console-role write is still refused first, on the portal's session and on
    a console session with no recent step-up, and a refused write changes nothing and
    leaves no audit entry."""
    console = await _console_role(db_async)
    console_id, description = console.id, console.description
    ordinary = Role(name=f"plain-{uuid.uuid4().hex[:8]}")
    db_async.add(ordinary)
    await db_async.commit()
    ordinary_id, ordinary_name = ordinary.id, ordinary.name
    portal = await make_admin(db_async, app_name="gaa-admin")
    stale = await make_admin(db_async)
    new_name = f"console-{uuid.uuid4().hex[:8]}"

    for headers in (portal.headers, stale.headers):
        refused = [
            await async_client.post(
                "/api/v1/auth/roles", json={"name": new_name}, headers=headers
            ),
            await async_client.patch(
                f"/api/v1/auth/roles/{console_id}",
                json={"description": "changed"},
                headers=headers,
            ),
            await async_client.patch(
                f"/api/v1/auth/roles/{ordinary_id}",
                json={"name": new_name},
                headers=headers,
            ),
            await async_client.delete(
                f"/api/v1/auth/roles/{console_id}", headers=headers
            ),
        ]
        assert all(_needs_step_up(r) for r in refused), [r.text for r in refused]

    db_async.expire_all()
    assert await db_async.scalar(select(Role.id).where(Role.name == new_name)) is None
    kept = await db_async.get(Role, console_id)
    assert kept is not None
    assert kept.description == description
    plain = await db_async.get(Role, ordinary_id)
    assert plain is not None
    assert plain.name == ordinary_name
    role_actions = ("role_create", "role_update", "role_delete")
    assert (
        await db_async.scalar(
            select(AuditEntry.id).where(AuditEntry.action.in_(role_actions))
        )
    ) is None

    # With a recent step-up the same write goes through and is audited.
    stepped_up = await make_admin(db_async, stepped_up=True)
    created = await async_client.post(
        "/api/v1/auth/roles", json={"name": new_name}, headers=stepped_up.headers
    )
    assert created.status_code == 201, created.text
    actions = await db_async.scalars(
        select(AuditEntry.action).where(AuditEntry.entity_id == created.json()["id"])
    )
    assert list(actions) == ["role_create"]


async def test_permission_create_needs_the_admin_console_step_up_on_every_session(
    async_client, db_async: AsyncSession
) -> None:
    """Defining a permission key is a role definition (ADR-0070 section 3) with no
    caller outside the admin console, so unlike ``/auth/roles`` the GMS portal's
    own session is not exempt."""
    body = {"action": "read", "entity": "thing", "access": "own"}
    portal = await make_admin(db_async, app_name="gaa-admin")
    refused = await async_client.post(
        "/api/v1/auth/permissions", json=body, headers=portal.headers
    )
    # Refused before any step-up could help: it is not an admin console session.
    assert refused.status_code == 403, refused.text
    console = await make_admin(db_async, stepped_up=True)
    created = await async_client.post(
        "/api/v1/auth/permissions", json=body, headers=console.headers
    )
    assert created.status_code == 201, created.text


async def test_permission_create_still_refuses_a_non_superuser(
    async_client, db_async: AsyncSession
) -> None:
    member = await make_admin(db_async, superuser=False, stepped_up=True)
    response = await async_client.post(
        "/api/v1/auth/permissions",
        json={"action": "read", "entity": "thing", "access": "own"},
        headers=member.headers,
    )
    assert response.status_code == 403, response.text
    assert response.json().get("code") != "step_up_required"


async def test_organisation_status_null_and_name_with_status_are_gated(
    async_client, db_async: AsyncSession
) -> None:
    """Sending ``status`` at all (even null) or beside a name edit needs step-up."""
    admin = await make_admin(db_async)
    for body in ({"status": None}, {"name": "Renamed", "status": "suspended"}):
        response = await async_client.patch(
            f"/api/v1/organisations/{ORG}", json=body, headers=admin.headers
        )
        assert _needs_step_up(response), (body, response.text)


async def test_superuser_name_edit_of_a_user_needs_no_step_up(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async)
    target = await make_user(db_async)
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        json={"first_name": "Renamed"},
        headers=admin.headers,
    )
    assert response.status_code == 200, response.text


@pytest.mark.parametrize(
    "body",
    [
        {"is_active": False},
        {"cms_access": "writer"},
        {"cms_signal_access": "writer"},
        {"email": "moved@example.com"},
        {"is_superuser": False},
        {"first_name": "Renamed", "is_active": False},
    ],
)
async def test_superuser_privilege_edit_of_a_user_needs_step_up(
    async_client, db_async: AsyncSession, body: dict[str, Any]
) -> None:
    admin = await make_admin(db_async)
    target = await make_user(db_async)
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}", json=body, headers=admin.headers
    )
    assert _needs_step_up(response), response.text


async def test_stepped_up_superuser_can_deactivate_and_delete_a_user(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async, stepped_up=True)
    target = await make_user(db_async)
    patched = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        json={"is_active": False},
        headers=admin.headers,
    )
    assert patched.status_code == 200, patched.text
    deleted = await async_client.delete(
        f"/api/v1/auth/users/{target.id}", headers=admin.headers
    )
    assert deleted.status_code == 200, deleted.text


async def test_unstepped_superuser_delete_of_a_user_is_refused(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async)
    target = await make_user(db_async)
    response = await async_client.delete(
        f"/api/v1/auth/users/{target.id}", headers=admin.headers
    )
    assert _needs_step_up(response), response.text


async def test_delegated_user_manager_is_never_asked_on_user_writes(
    async_client, db_async: AsyncSession
) -> None:
    """A ``user.manage`` holder who is not a superuser keeps today's behaviour: the
    name edit works and anything more is the usual 403, never ``step_up_required``."""
    from src.auth.models import RoleAssignmentScope
    from src.auth.permissions import seed_permissions_and_roles_async
    from tests.factories import assign_role, make_department, make_employee

    await seed_permissions_and_roles_async(db_async)
    manager = await make_admin(db_async, app_name="hr", superuser=False)
    role = await db_async.scalar(select(Role).where(Role.name == "department-manager"))
    assert role is not None
    department = await make_department(db_async, "step-up-delegated")
    target = await make_user(db_async)
    await make_employee(db_async, user=manager.user, department_id=department.id)
    await make_employee(db_async, user=target, department_id=department.id)
    await assign_role(
        db_async,
        user=manager.user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )
    url = f"/api/v1/auth/users/{target.id}"
    renamed = await async_client.patch(
        url, json={"first_name": "Renamed"}, headers=manager.headers
    )
    assert renamed.status_code == 200, renamed.text
    deactivated = await async_client.patch(
        url, json={"is_active": False}, headers=manager.headers
    )
    assert deactivated.status_code == 403
    assert not _needs_step_up(deactivated), deactivated.text
    deleted = await async_client.delete(url, headers=manager.headers)
    assert deleted.status_code == 403
    assert not _needs_step_up(deleted), deleted.text


_PORTAL_FIELD_BODIES = [
    {"is_active": False},
    {"cms_access": "writer"},
    {"cms_signal_access": "writer"},
    {"first_name": "Renamed", "is_active": True},
]
_CONSOLE_ONLY_BODIES = [
    {"password": "a-long-enough-pass-1"},
    {"email": "moved@example.com"},
    {"username": "moved-name"},
    {"is_active": False, "email": "moved@example.com"},
]


@pytest.mark.parametrize("body", _PORTAL_FIELD_BODIES + _CONSOLE_ONLY_BODIES)
async def test_gms_portal_user_patch_needs_step_up(
    async_client, db_async: AsyncSession, body: dict[str, Any]
) -> None:
    admin = await make_admin(db_async, app_name="gaa-admin")
    target = await make_user(db_async)
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}", json=body, headers=admin.headers
    )
    assert _needs_step_up(response), response.text


@pytest.mark.parametrize(
    ("body", "needs"),
    [(b, False) for b in _PORTAL_FIELD_BODIES]
    + [(b, True) for b in _CONSOLE_ONLY_BODIES],
)
async def test_gms_portal_step_up_covers_only_its_own_user_fields(
    async_client, db_async: AsyncSession, body: dict[str, Any], needs: bool
) -> None:
    admin = await make_admin(db_async, app_name="gaa-admin", stepped_up=True)
    target = await make_user(db_async)
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}", json=body, headers=admin.headers
    )
    assert _needs_step_up(response) is needs, response.text


async def test_gms_portal_session_always_needs_step_up_to_delete_a_user(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async, app_name="gaa-admin")
    target = await make_user(db_async)
    response = await async_client.delete(
        f"/api/v1/auth/users/{target.id}", headers=admin.headers
    )
    assert _needs_step_up(response), response.text


_EVENT = {
    "name": "Gala",
    "event_date": "2030-01-01",
    "closes_at": "2030-01-01T23:00:00Z",
}


async def test_printix_event_create_with_an_organisation_needs_step_up(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async)
    response = await async_client.post(
        "/api/v1/ticketing/admin/events",
        json={**_EVENT, "organisation_id": ORG},
        headers=admin.headers,
    )
    assert _needs_step_up(response), response.text


@pytest.mark.parametrize("extra", [{}, {"organisation_id": None}])
async def test_printix_event_create_without_an_organisation_needs_no_step_up(
    async_client, db_async: AsyncSession, extra: dict[str, Any]
) -> None:
    admin = await make_admin(db_async)
    response = await async_client.post(
        "/api/v1/ticketing/admin/events",
        json={**_EVENT, **extra},
        headers=admin.headers,
    )
    assert response.status_code == 201, response.text


async def test_stepped_up_printix_event_create_with_an_organisation_works(
    async_client, db_async: AsyncSession
) -> None:
    from tests.organisations.support import make_org

    org = await make_org(db_async, "Gala Co")
    admin = await make_admin(db_async, stepped_up=True)
    response = await async_client.post(
        "/api/v1/ticketing/admin/events",
        json={**_EVENT, "organisation_id": org.id},
        headers=admin.headers,
    )
    assert response.status_code != 403, response.text
    assert not _needs_step_up(response), response.text


async def test_pairing_revoke_stays_open_without_step_up(
    async_client, db_async: AsyncSession
) -> None:
    """Revoking a gate pairing is an emergency action (ADR-0070 section 3)."""
    admin = await make_admin(db_async)
    response = await async_client.post(
        f"/api/v1/ticketing/admin/pairings/{ID}/revoke", headers=admin.headers
    )
    assert not _needs_step_up(response), response.text


#: Superuser write routes the access rule leaves ungated, mirroring the "left
#: ungated" list in ADR-0070 section 3. Each needs a reason there.
UNGATED_SUPERUSER_WRITES = {
    ("POST", "/api/v1/organisations"),
    ("POST", "/api/v1/admin/moderation/organisers/{}/reject"),
    ("POST", "/api/v1/auth/password/recovery/preview"),
    ("POST", "/api/v1/ticketing/admin/events/{}/close"),
    ("POST", "/api/v1/ticketing/admin/events/{}/tickets/import"),
    ("POST", "/api/v1/ticketing/admin/pairings/{}/revoke"),
    ("POST", "/api/v1/ticketing/admin/tickets/{}/unvoid"),
    ("POST", "/api/v1/ticketing/admin/tickets/{}/void"),
    ("POST", "/api/v1/bookings/admin/businesses/{}/listing/approve"),
    ("POST", "/api/v1/bookings/admin/businesses/{}/listing/withdraw"),
    ("POST", "/api/v1/rewards/admin/adjustments"),
    ("POST", "/api/v1/rewards/admin/flags/{}/resolve"),
    ("POST", "/api/v1/webhooks-out/admin/endpoints/{}/disable"),
}

#: Superuser or admin write routes the widened scan (#2448) found that the access
#: rule leaves ungated, each with the reason. Routes found ungated that are worth an
#: owner decision are listed on #2448 (product access, access reviews).
WIDENED_UNGATED_WRITES: dict[tuple[str, str], str] = {
    (
        "DELETE",
        "/api/v1/auth/users/me",
    ): "deletes the caller's own account; never another person's access",
    (
        "POST",
        "/api/v1/auth/users",
    ): "superuser only. It accepts a password chosen by the creating superuser (a credential that superuser knows), for an account with no roles and never a superuser (403); every grant of access is a separate, gated role write (decided in #2469: documented, not gated)",
    (
        "POST",
        "/api/v1/hr/setup/organisation",
    ): "seeds the GAA structure; its description says it never changes staff or access",
    (
        "PUT",
        "/api/v1/hr/setup/workflows/{}",
    ): "future approval stages only; existing instance snapshots are kept. Turning self-approval on or distinct approvers off is gated inline (policy_guard: key hr.approval_policy.weaken plus step-up, #3905); tests/baseline/test_policy_self_approval_guard.py",
    (
        "POST",
        "/api/v1/hr/setup/catalogue",
    ): "creates missing reference data (grades, policies, workflow templates); no access",
    (
        "POST",
        "/api/v1/hr/setup/staff/balances/import",
    ): "imports leave balances inside the caller's organisation; no access",
    (
        "POST",
        "/api/v1/hr/setup/staff/{}/approve-registration",
    ): "a delegated HR action: an hr.setup.manage holder (never asked for step-up by design) lifts registration_pending and grants only the staff role; the superuser path is accepted too because gating superusers would lock them out of the HR app, which cannot step up (decided in #2469)",
    (
        "POST",
        "/api/v1/hr/setup/staff/{}/balance",
    ): "adjusts one leave balance; no access",
    (
        "POST",
        "/api/v1/hr/setup/staff/{}/offboard",
    ): "offboarding removes access; a superuser target also needs a two-step superuser (#1491)",
    ("PUT", "/api/v1/hr/setup/grades/{}"): "grade configuration; no access",
    (
        "POST",
        "/api/v1/hr/setup/job-import",
    ): "adds missing jobs (grades) of the airport structure, as creating a grade by hand does; no person, role or access. Choosing or confirming the roles of a job is gated",
    (
        "PUT",
        "/api/v1/hr/setup/policies/{}",
    ): "leave policy configuration; no access. Turning self-approval on or distinct approvers off is gated inline (policy_guard: key hr.approval_policy.weaken plus step-up, #3905); tests/baseline/test_policy_self_approval_guard.py",
    (
        "PUT",
        "/api/v1/hr/setup/staff/{}",
    ): "a delegated HR action: its body (StaffInput) can set department and grade, which feed product access and department-scoped roles, but not email, roles or permissions; the policy that maps grades to products is gated, and the HR app cannot step up, so it stays ungated (decided in #2469)",
    (
        "POST",
        "/api/v1/utils/test-email/",
    ): "sends one fixed test email to an address of the caller's choice (key operations.test_email.send, five a minute); changes nothing",
}

_GUARDED_MODULES = {
    "organisations",
    "ticketing",
    "events",
    "bookings",
    "auth",
    "webhooks_out",
    "rewards",
    "hr",
    "baseline",  # the /hr/setup routes
    "payments",
    "feature_flags",
    "cms",
    "content_distribution",
    "operations",  # the /utils routes moved here (#2999)
}
#: Body fields that assign a record to an organisation. A write route that takes one
#: and is a superuser or admin route is a grant unless it says otherwise.
_ORGANISATION_FIELDS = {
    "organisation_id",
    "owner_organisation_id",
    "organiser_organisation",
    "organiser_organisation_id",
    "member_organisation_id",
    "tenant_id",
}
#: Routes that take an organisation field, are not step-up gated, and why that is fine.
ORGANISATION_FIELD_UNGATED: dict[tuple[str, str], str] = {
    (
        "POST",
        "/api/v1/hr/setup/staff/balances/import",
    ): "HR leave balances for an organisation the caller manages; no access",
    (
        "PUT",
        "/api/v1/hr/setup/staff/{}",
    ): "organisation_id only names the organisation whose HR setup the caller manages (the service checks it against the staff member's department organisation); see its reason in WIDENED_UNGATED_WRITES",
}
_SUPERUSER_DEPENDENCIES = {
    "get_current_active_superuser",
    "get_current_mfa_superuser",
    "get_step_up_superuser",
    "require_ticketing_admin",
    "require_ticketing_grant_admin",
}


def _admin_write_routes() -> dict[tuple[str, str], set[str]]:
    """Every write route in the guarded modules that is a superuser or admin route,
    with the organisation fields its body carries: a superuser dependency, an
    ``/admin`` or ``/hr/setup`` path, or an inline ``is_superuser`` check."""
    from src.main import app

    found: dict[tuple[str, str], set[str]] = {}
    for path, route in _api_routes(app.routes, ""):
        module = route.endpoint.__module__.split(".")[1:2]
        if not module or module[0] not in _GUARDED_MODULES:
            continue
        try:
            source = inspect.getsource(route.endpoint)
        except OSError, TypeError:
            source = ""
        if not (
            _gate_names(route.dependant) & _SUPERUSER_DEPENDENCIES
            or "/admin" in path
            or "/hr/setup" in path
            or "is_superuser" in source
            # These were superuser-only and are keyed now (#3424).
            or (
                module[0] in {"organisations", "operations"}
                and "require_global_permission" in _gate_names(route.dependant)
            )
        ):
            continue
        body_field = getattr(route, "body_field", None)
        model = getattr(getattr(body_field, "field_info", None), "annotation", None)
        if getattr(model, "model_fields", None) is None:
            model = getattr(body_field, "type_", None)
        fields = set(getattr(model, "model_fields", {})) & _ORGANISATION_FIELDS
        for method in route.methods or ():
            if method not in {"GET", "HEAD", "OPTIONS"}:
                found[(method, _template(path))] = fields
    return found


def test_every_superuser_write_route_is_gated_or_explicitly_ungated() -> None:
    """A new superuser or admin write in the guarded modules (superuser dependency,
    ``/admin`` or ``/hr/setup`` path, or an inline ``is_superuser`` check) must use the
    step-up gate or be added to ``UNGATED_SUPERUSER_WRITES`` (and the ADR list) or
    ``WIDENED_UNGATED_WRITES`` with a reason (#2448)."""
    gated = _gated_routes()
    found = set(_admin_write_routes())
    assert found, "no superuser write routes found"
    allowed = UNGATED_SUPERUSER_WRITES | set(WIDENED_UNGATED_WRITES)
    assert sorted(found - gated - allowed) == []
    # An allowlist entry that is gone or now gated is stale: keep it honest.
    assert sorted(allowed - found) == []
    assert sorted(allowed & gated) == []
    assert all(WIDENED_UNGATED_WRITES.values())


def test_admin_writes_with_an_organisation_field_are_gated_or_allowlisted() -> None:
    """A creation that assigns an organisation is a grant (printix event create was
    one): a superuser or admin write whose body has an organisation field is gated, or
    listed in ``ORGANISATION_FIELD_UNGATED`` with a reason (#2448).

    Detection reads plain single-model request bodies only (not several body
    parameters or nested models), and the inline ``is_superuser`` detection in
    ``_admin_write_routes`` is textual (the endpoint's source contains the word)."""
    gated = _gated_routes()
    # The detection must see a known gated route that carries the field, or this test
    # could pass for the wrong reason.
    known = ("POST", "/api/v1/ticketing/admin/events")
    assert _admin_write_routes()[known] == {"organisation_id"}
    assert known in gated
    with_field = {key for key, fields in _admin_write_routes().items() if fields}
    assert sorted(with_field - gated - set(ORGANISATION_FIELD_UNGATED)) == []
    assert sorted(set(ORGANISATION_FIELD_UNGATED) - with_field) == []
    assert sorted(set(ORGANISATION_FIELD_UNGATED) & gated) == []


async def _review_target(db: AsyncSession, role_name: str = "staff"):
    from src.auth.models import RoleAssignmentScope, UserRoleAssignment

    await _console_role(db)
    role = await db.scalar(select(Role).where(Role.name == role_name))
    assert role is not None
    target = await make_user(db)
    held = UserRoleAssignment(
        organisation_id="gaa",
        user_id=target.id,
        role_id=role.id,
        scope=RoleAssignmentScope.SELF,
    )
    db.add(held)
    await db.commit()
    return held


def _review_body(decision: str) -> dict[str, str]:
    return {"decision": decision, "reason": "Quarterly access review"}


async def test_access_review_revoke_needs_step_up_but_retain_does_not(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async)
    held = await _review_target(db_async)
    url = f"/api/v1/auth/access-reviews/{held.id}"
    refused = await async_client.post(
        url, json=_review_body("REVOKE"), headers=admin.headers
    )
    assert _needs_step_up(refused), refused.text
    retained = await async_client.post(
        url, json=_review_body("RETAIN"), headers=admin.headers
    )
    assert retained.status_code == 201, retained.text
    stepped = await make_admin(db_async, stepped_up=True)
    revoked = await async_client.post(
        url, json=_review_body("REVOKE"), headers=stepped.headers
    )
    assert revoked.status_code == 201, revoked.text


async def test_access_review_revoke_has_no_portal_exemption(
    async_client, db_async: AsyncSession
) -> None:
    """The portal's access-review screen moved to the admin console (#2274): a portal
    session needs a step-up it cannot give, for an ordinary role and a console role."""
    portal = await make_admin(db_async, app_name="gaa-admin")
    ordinary = await _review_target(db_async)
    console = await _review_target(db_async, "console-staff")
    for held in (ordinary, console):
        refused = await async_client.post(
            f"/api/v1/auth/access-reviews/{held.id}",
            json=_review_body("REVOKE"),
            headers=portal.headers,
        )
        assert _needs_step_up(refused), refused.text
    retained = await async_client.post(
        f"/api/v1/auth/access-reviews/{ordinary.id}",
        json=_review_body("RETAIN"),
        headers=portal.headers,
    )
    assert retained.status_code == 201, retained.text


async def test_legacy_role_link_revoke_is_refused_from_a_portal_session(
    async_client, db_async: AsyncSession
) -> None:
    """A never-scoped ``UserRoleLink`` is revoked through the same review route: a
    GMS portal session, stepped up or not, cannot revoke it (#2274, #4203); a
    stepped-up console session can."""
    from src.auth.models import UserRoleLink

    target = await make_user(db_async)
    role = Role(name=f"legacy-{uuid.uuid4().hex[:8]}")
    db_async.add(role)
    await db_async.commit()
    target_id, role_id = target.id, role.id
    db_async.add(UserRoleLink(user_id=target_id, role_id=role_id))
    await db_async.commit()
    review_id = uuid.uuid5(uuid.NAMESPACE_URL, f"gaa-legacy:{target_id}:{role_id}")
    url = f"/api/v1/auth/access-reviews/{review_id}"
    for stepped_up in (False, True):
        portal = await make_admin(db_async, app_name="gaa-admin", stepped_up=stepped_up)
        refused = await async_client.post(
            url, json=_review_body("REVOKE"), headers=portal.headers
        )
        assert _needs_step_up(refused), refused.text
    assert await db_async.get(UserRoleLink, (target_id, role_id)) is not None
    console = await make_admin(db_async, stepped_up=True)
    revoked = await async_client.post(
        url, json=_review_body("REVOKE"), headers=console.headers
    )
    assert revoked.status_code == 201, revoked.text
    db_async.expire_all()
    assert await db_async.get(UserRoleLink, (target_id, role_id)) is None


async def test_product_access_policy_write_needs_step_up(
    async_client, db_async: AsyncSession
) -> None:
    url = "/api/v1/hr/setup/product-access/marine"
    portal = await make_admin(db_async, app_name="gaa-admin")
    refused = await async_client.put(
        url, json={"grade_ids": []}, headers=portal.headers
    )
    assert _needs_step_up(refused), refused.text
    stepped = await make_admin(db_async, app_name="gaa-admin", stepped_up=True)
    allowed = await async_client.put(
        url, json={"grade_ids": []}, headers=stepped.headers
    )
    assert allowed.status_code == 200, allowed.text
    console = await make_admin(db_async, stepped_up=True)
    assert (
        await async_client.put(url, json={"grade_ids": []}, headers=console.headers)
    ).status_code == 200


# --- reactivating an account that holds console access (#3453) ---------------------


async def _deactivated_holder(
    db: AsyncSession, *, role: Role | None, as_link: bool = False
) -> User:
    from src.auth.models import RoleAssignmentScope, UserRoleAssignment, UserRoleLink

    target = await make_user(db)
    if role is not None and as_link:
        db.add(UserRoleLink(user_id=target.id, role_id=role.id))
    elif role is not None:
        db.add(
            UserRoleAssignment(
                organisation_id="gaa",
                user_id=target.id,
                role_id=role.id,
                scope=RoleAssignmentScope.SELF,
            )
        )
    target.is_active = False
    db.add(target)
    await db.commit()
    return target


async def _is_active(db: AsyncSession, user: User) -> bool:
    await db.refresh(user)
    return user.is_active


@pytest.mark.parametrize("as_link", [False, True])
async def test_portal_session_cannot_reactivate_a_console_role_holder(
    async_client, db_async: AsyncSession, as_link: bool
) -> None:
    console = await _console_role(db_async)
    admin = await make_admin(db_async, app_name="gaa-admin")
    target = await _deactivated_holder(db_async, role=console, as_link=as_link)
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        json={"is_active": True},
        headers=admin.headers,
    )
    assert _needs_step_up(response), response.text
    assert await _is_active(db_async, target) is False


@pytest.mark.parametrize("as_link", [False, True])
async def test_stepped_up_portal_session_still_cannot_reactivate_a_console_role_holder(
    async_client, db_async: AsyncSession, as_link: bool
) -> None:
    console = await _console_role(db_async)
    admin = await make_admin(db_async, app_name="gaa-admin", stepped_up=True)
    target = await _deactivated_holder(db_async, role=console, as_link=as_link)
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        json={"is_active": True},
        headers=admin.headers,
    )
    assert _needs_step_up(response), response.text
    assert await _is_active(db_async, target) is False


async def test_stepped_up_portal_session_still_cannot_reactivate_a_superuser(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async, app_name="gaa-admin", stepped_up=True)
    target = await _deactivated_holder(db_async, role=None)
    target.is_superuser = True
    db_async.add(target)
    await db_async.commit()
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        json={"is_active": True},
        headers=admin.headers,
    )
    assert _needs_step_up(response), response.text
    assert await _is_active(db_async, target) is False


async def test_stepped_up_portal_session_still_cannot_delete_a_user(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async, app_name="gaa-admin", stepped_up=True)
    target = await make_user(db_async)
    response = await async_client.delete(
        f"/api/v1/auth/users/{target.id}", headers=admin.headers
    )
    assert _needs_step_up(response), response.text


async def test_unstepped_console_session_cannot_reactivate_a_console_role_holder(
    async_client, db_async: AsyncSession
) -> None:
    console = await _console_role(db_async)
    admin = await make_admin(db_async)
    target = await _deactivated_holder(db_async, role=console)
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        json={"is_active": True},
        headers=admin.headers,
    )
    assert _needs_step_up(response), response.text
    assert await _is_active(db_async, target) is False


async def test_a_role_with_the_console_access_key_counts_as_console_access(
    async_client, db_async: AsyncSession
) -> None:
    from src.auth.models import RolePermissionLink

    await _console_role(db_async)
    key = await db_async.scalar(
        select(Permission).where(Permission.key == step_up.CONSOLE_ACCESS_KEY)
    )
    assert key is not None
    keyed = Role(name=f"plain-{uuid.uuid4().hex[:8]}")
    db_async.add(keyed)
    await db_async.flush()
    db_async.add(RolePermissionLink(role_id=keyed.id, permission_id=key.id))
    await db_async.commit()
    admin = await make_admin(db_async, app_name="gaa-admin")
    target = await _deactivated_holder(db_async, role=keyed)
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        json={"is_active": True},
        headers=admin.headers,
    )
    assert _needs_step_up(response), response.text
    assert await _is_active(db_async, target) is False


async def test_a_stepped_up_console_session_may_reactivate_a_console_role_holder(
    async_client, db_async: AsyncSession
) -> None:
    console = await _console_role(db_async)
    admin = await make_admin(db_async, stepped_up=True)
    target = await _deactivated_holder(db_async, role=console)
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        json={"is_active": True},
        headers=admin.headers,
    )
    assert response.status_code == 200, response.text
    assert await _is_active(db_async, target) is True


async def test_portal_session_still_reactivates_an_account_without_console_roles(
    async_client, db_async: AsyncSession
) -> None:
    ordinary = Role(name=f"plain-{uuid.uuid4().hex[:8]}")
    db_async.add(ordinary)
    await db_async.commit()
    admin = await make_admin(db_async, app_name="gaa-admin", stepped_up=True)
    with_role = await _deactivated_holder(db_async, role=ordinary)
    without_role = await _deactivated_holder(db_async, role=None)
    for target in (with_role, without_role):
        response = await async_client.patch(
            f"/api/v1/auth/users/{target.id}",
            json={"is_active": True},
            headers=admin.headers,
        )
        assert response.status_code == 200, response.text
        assert await _is_active(db_async, target) is True


async def test_portal_session_may_still_deactivate_a_console_role_holder(
    async_client, db_async: AsyncSession
) -> None:
    console = await _console_role(db_async)
    admin = await make_admin(db_async, app_name="gaa-admin", stepped_up=True)
    target = await make_user(db_async)
    from src.auth.models import RoleAssignmentScope, UserRoleAssignment

    db_async.add(
        UserRoleAssignment(
            organisation_id="gaa",
            user_id=target.id,
            role_id=console.id,
            scope=RoleAssignmentScope.SELF,
        )
    )
    await db_async.commit()
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        json={"is_active": False},
        headers=admin.headers,
    )
    assert response.status_code == 200, response.text
    assert await _is_active(db_async, target) is False


async def test_portal_session_cannot_reactivate_an_inactive_superuser(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async, app_name="gaa-admin")
    target = await make_user(db_async, superuser=True)
    target.is_active = False
    db_async.add(target)
    await db_async.commit()
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        json={"is_active": True},
        headers=admin.headers,
    )
    assert _needs_step_up(response), response.text
    assert await _is_active(db_async, target) is False


async def test_a_stepped_up_console_session_may_reactivate_an_inactive_superuser(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async, stepped_up=True)
    target = await make_user(db_async, superuser=True)
    target.is_active = False
    db_async.add(target)
    await db_async.commit()
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        json={"is_active": True},
        headers=admin.headers,
    )
    assert response.status_code == 200, response.text
    assert await _is_active(db_async, target) is True


async def test_reactivation_sent_with_other_portal_fields_is_still_refused(
    async_client, db_async: AsyncSession
) -> None:
    console = await _console_role(db_async)
    admin = await make_admin(db_async, app_name="gaa-admin")
    target = await _deactivated_holder(db_async, role=console)
    before = target.first_name
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        json={"is_active": True, "first_name": "Renamed", "cms_access": "writer"},
        headers=admin.headers,
    )
    assert _needs_step_up(response), response.text
    await db_async.refresh(target)
    assert target.is_active is False
    assert target.first_name == before
    assert target.cms_access != "writer"


async def test_a_sid_less_token_cannot_reactivate_a_console_role_holder(
    async_client, db_async: AsyncSession
) -> None:
    from datetime import timedelta

    console = await _console_role(db_async)
    admin = await make_user(db_async, superuser=True)
    token = create_access_token(admin.id, expires_delta=timedelta(minutes=5))
    target = await _deactivated_holder(db_async, role=console)
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        json={"is_active": True},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert _needs_step_up(response), response.text
    assert await _is_active(db_async, target) is False


async def test_an_ended_console_assignment_does_not_need_step_up_to_reactivate(
    async_client, db_async: AsyncSession
) -> None:
    from datetime import timedelta

    from src.auth.models import UserRoleAssignment

    console = await _console_role(db_async)
    admin = await make_admin(db_async, app_name="gaa-admin", stepped_up=True)
    target = await _deactivated_holder(db_async, role=console)
    assignment = await db_async.scalar(
        select(UserRoleAssignment).where(UserRoleAssignment.user_id == target.id)
    )
    assert assignment is not None
    assignment.effective_to = utc_now() - timedelta(days=1)
    db_async.add(assignment)
    await db_async.commit()
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        json={"is_active": True},
        headers=admin.headers,
    )
    assert response.status_code == 200, response.text
    assert await _is_active(db_async, target) is True


# --- the stamp names the action it approved (#4247) --------------------------------


async def _step_up_with(
    async_client, db_async: AsyncSession, action: str | None
) -> tuple[Admin, str]:
    admin = await make_admin(db_async, app_name="hr", superuser=False)
    body: dict[str, str] = {"code": admin.code()}
    if action is not None:
        body["action"] = action
    response = await async_client.post(STEP_UP, json=body, headers=admin.headers)
    assert response.status_code == 200, response.text
    await db_async.refresh(admin.row)
    return admin, admin.headers["Authorization"][7:]


async def test_a_view_pay_code_stamp_does_not_open_other_admin_actions(
    async_client, db_async: AsyncSession
) -> None:
    admin, token = await _step_up_with(async_client, db_async, "view_pay")
    assert admin.row.step_up_action == "view_pay"
    await step_up.require_step_up(
        db_async, admin.user, token, app_key="hr", action="view_pay"
    )
    with pytest.raises(step_up.StepUpRequiredError):
        await step_up.require_step_up(db_async, admin.user, token, app_key="hr")


async def test_an_other_admin_code_stamp_does_not_open_pay_reads(
    async_client, db_async: AsyncSession
) -> None:
    admin, token = await _step_up_with(async_client, db_async, "other_admin")
    assert admin.row.step_up_action == "other_admin"
    await step_up.require_step_up(db_async, admin.user, token, app_key="hr")
    with pytest.raises(step_up.StepUpRequiredError):
        await step_up.require_step_up(
            db_async, admin.user, token, app_key="hr", action="view_pay"
        )


async def test_a_code_stamp_with_no_action_keeps_its_session_wide_scope(
    async_client, db_async: AsyncSession
) -> None:
    admin, token = await _step_up_with(async_client, db_async, None)
    assert admin.row.step_up_action is None
    await step_up.require_step_up(db_async, admin.user, token, app_key="hr")
    await step_up.require_step_up(
        db_async, admin.user, token, app_key="hr", action="view_pay"
    )


async def test_a_rotated_session_keeps_the_stamp_action(
    async_client, db_async: AsyncSession
) -> None:
    admin, _ = await _step_up_with(async_client, db_async, "view_pay")
    new_row, _ = await service.rotate_session(
        session=db_async, db_session=admin.row, user=admin.user
    )
    assert new_row.step_up_action == "view_pay"


async def test_an_unknown_step_up_action_is_refused(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async)
    response = await async_client.post(
        STEP_UP,
        json={"code": admin.code(), "action": "move_money"},
        headers=admin.headers,
    )
    assert response.status_code == 422


APPOINT = "/api/v1/auth/admin/organisations/gaa/first-hr-admin"


@pytest.mark.parametrize(
    "case",
    [
        "stale",
        "wrong-app",
        "no-mfa",
        "self",
        "inactive",
        "unverified",
        "extra",
        "unknown",
        "suspended",
        "pending",
        "ended",
        "no-hr",
    ],
)
async def test_first_hr_admin_refusals(
    async_client, db_async: AsyncSession, case: str
) -> None:
    from src.organisations.models import OrganisationStatus, PlatformOrganisation

    admin = await make_admin(
        db_async,
        stepped_up=True,
        mfa=case != "no-mfa",
        app_name="hr" if case == "wrong-app" else ADMIN_APP,
    )
    user = await make_user(db_async, verified=case != "unverified")
    await make_role_with_permission(db_async, role_name="hr-admin")
    if case == "pending":
        user.registration_pending = True
    if case == "ended":
        dept = await make_department(db_async)
        employment = await make_employee(db_async, user=user, department_id=dept.id)
        employment.end_date = utc_now().date() - timedelta(days=2)
    if case == "no-hr":
        db_async.add(
            PlatformOrganisation(
                id="missing", slug="missing", name="Example", kind="client"
            )
        )
    if case == "stale":
        admin.row.step_up_verified_at = utc_now().replace(tzinfo=UTC) - timedelta(
            days=1
        )
    if case == "inactive":
        user.is_active = False
    if case == "suspended":
        org = await db_async.get(PlatformOrganisation, "gaa")
        assert org
        org.status = OrganisationStatus.SUSPENDED
    await db_async.commit()
    body = {"user_id": str(admin.user.id if case == "self" else user.id)}
    if case == "extra":
        body["scope"] = "ALL"
    result = await async_client.post(
        APPOINT.replace("gaa", "missing") if case in {"unknown", "no-hr"} else APPOINT,
        headers=admin.headers,
        json=body,
    )
    assert result.status_code == {
        "unknown": 404,
        "no-hr": 400,
        "ended": 400,
        "extra": 422,
        "inactive": 400,
        "suspended": 400,
    }.get(case, 403), result.text
    reasons = {
        "self": "appoint yourself",
        "inactive": "closed or inactive",
        "pending": "not ready for staff sign-in",
        "suspended": "organisation is inactive",
        "no-hr": "does not have HR",
        "ended": "employment has ended",
        "unverified": "email_verification_required",
        "stale": "step_up_required",
        "no-mfa": "with your authenticator",
    }
    assert reasons.get(case, "").lower() in result.text.lower(), result.text


@pytest.mark.parametrize("scope", ["DEPARTMENT", "SELF"])
async def test_first_hr_admin_counts_only_the_whole_organisation(
    async_client, db_async: AsyncSession, scope: str
) -> None:
    from src.auth.models import RoleAssignmentScope
    from tests.factories import assign_role

    admin = await make_admin(db_async, stepped_up=True)
    holder = await make_user(db_async)
    target = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, role_name="hr-admin")
    dept = await make_department(db_async)
    await make_employee(db_async, user=holder, department_id=dept.id)
    await assign_role(
        db_async,
        user=holder,
        role=role,
        scope=RoleAssignmentScope(scope),
        department_id=dept.id if scope == "DEPARTMENT" else None,
    )
    await db_async.commit()
    options = await async_client.get(
        "/api/v1/auth/admin/organisations", headers=admin.headers
    )
    gaa = next(o for o in options.json()["data"] if o["id"] == "gaa")
    assert gaa["has_hr_admin"] is False
    response = await async_client.post(
        APPOINT, headers=admin.headers, json={"user_id": str(target.id)}
    )
    assert response.status_code == 201, response.text


async def test_first_hr_admin_reads_the_account_after_its_lock(
    async_client, db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.auth.models import UserRoleAssignment
    from src.organisations import grants

    admin = await make_admin(db_async, stepped_up=True)
    target = await make_user(db_async)
    await make_role_with_permission(db_async, role_name="hr-admin")
    await db_async.commit()
    take = grants._take_account_lock

    async def closed_while_waiting(session: AsyncSession, user_id) -> None:
        await take(session, user_id)
        target.is_active = False
        await db_async.commit()

    monkeypatch.setattr(grants, "_take_account_lock", closed_while_waiting)
    response = await async_client.post(
        APPOINT, headers=admin.headers, json={"user_id": str(target.id)}
    )
    assert response.status_code == 400, response.text
    assert "closed or inactive" in response.text
    assert (
        await db_async.scalar(
            select(UserRoleAssignment).where(UserRoleAssignment.user_id == target.id)
        )
        is None
    )


async def test_first_hr_admin_is_undone_when_the_audit_fails(
    async_client, db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.auth import admin_service
    from src.auth.models import UserRoleAssignment

    admin = await make_admin(db_async, stepped_up=True)
    target = await make_user(db_async)
    await make_role_with_permission(db_async, role_name="hr-admin")
    await db_async.commit()
    target_id = target.id

    async def fail(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("audit")

    monkeypatch.setattr(admin_service, "_audit", fail)
    with pytest.raises(RuntimeError, match="audit"):
        await async_client.post(
            APPOINT, headers=admin.headers, json={"user_id": str(target_id)}
        )
    await db_async.rollback()
    assert (
        await db_async.scalar(
            select(UserRoleAssignment).where(UserRoleAssignment.user_id == target_id)
        )
        is None
    )


async def test_first_hr_admin_only_once(async_client, db_async: AsyncSession) -> None:
    import asyncio

    from src.auth.models import UserRoleAssignment
    from src.staff.models import EmploymentRecord

    admin = await make_admin(db_async, stepped_up=True)
    people = [await make_user(db_async) for _ in range(2)]
    role, _ = await make_role_with_permission(
        db_async, "hr.staff.read", role_name="hr-admin"
    )

    async def appoint(user: User):
        return await async_client.post(
            APPOINT, headers=admin.headers, json={"user_id": str(user.id)}
        )

    results = await asyncio.gather(*(appoint(p) for p in people))
    assert sorted(r.status_code for r in results) == [201, 409], [
        r.text for r in results
    ]
    winner = people[0] if results[0].status_code == 201 else people[1]
    conflict = next(r for r in results if r.status_code == 409)
    assert conflict.json()["code"] == "hr_admin_exists"
    assert "Barrels HR" in conflict.text
    assert str(winner.id) not in conflict.text
    assert (
        await db_async.scalar(
            select(AuditEntry.actor_user_id).where(
                AuditEntry.action == "role_grant",
                AuditEntry.entity_id == str(winner.id),
            )
        )
        == admin.user.id
    )
    assert (
        await db_async.scalar(
            select(EmploymentRecord).where(EmploymentRecord.user_id == winner.id)
        )
        is None
    )
    token = create_access_token(winner.id, expires_delta=timedelta(minutes=5))
    entry = await async_client.get(
        "/api/v1/hr/me/organisations", headers={"Authorization": f"Bearer {token}"}
    )
    assert entry.status_code == 200, entry.text
    assert [(row["id"], row["scope"]) for row in entry.json()] == [("gaa", "ALL")]
    options = await async_client.get(
        "/api/v1/auth/admin/organisations", headers=admin.headers
    )
    assert any(o["id"] == "gaa" and o["has_hr_admin"] for o in options.json()["data"])
    grant = await db_async.scalar(
        select(UserRoleAssignment).where(
            UserRoleAssignment.user_id == winner.id,
            UserRoleAssignment.role_id == role.id,
        )
    )
    assert grant
    grant.effective_to = utc_now()
    await db_async.commit()
    assert (await appoint(winner)).status_code == 201


async def test_first_hr_admin_generic_grant(
    async_client, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async, stepped_up=True)
    user = await make_user(db_async)
    role, _ = await make_role_with_permission(
        db_async, "hr.staff.read", role_name="hr-admin"
    )
    body = {
        "user_id": str(user.id),
        "role_id": str(role.id),
        "organisation_id": "gaa",
        "scope": "ALL",
    }
    result = await async_client.post(
        "/api/v1/auth/admin/role-assignments", headers=admin.headers, json=body
    )
    assert result.status_code == 403, result.text
    link = await async_client.put(
        f"/api/v1/auth/admin/people/{user.id}/roles/{role.id}", headers=admin.headers
    )
    assert link.status_code == 403


@pytest.mark.parametrize("reason", ["inactive", "ended", "future"])
async def test_first_hr_admin_replaces_ineffective_holder(
    async_client, db_async: AsyncSession, reason: str
) -> None:
    from src.auth.models import RoleAssignmentScope
    from tests.factories import assign_role

    admin = await make_admin(db_async, stepped_up=True)
    former = await make_user(db_async)
    target = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, role_name="hr-admin")
    grant = await assign_role(
        db_async, user=former, role=role, scope=RoleAssignmentScope.ALL
    )
    if reason == "inactive":
        former.is_active = False
    elif reason == "ended":
        dept = await make_department(db_async)
        record = await make_employee(db_async, user=former, department_id=dept.id)
        record.end_date = utc_now().date() - timedelta(days=2)
    else:
        grant.effective_from = utc_now() + timedelta(days=1)
    await db_async.commit()
    response = await async_client.post(
        APPOINT, headers=admin.headers, json={"user_id": str(target.id)}
    )
    assert response.status_code == 201, response.text
    assert response.json()["is_effective"]
