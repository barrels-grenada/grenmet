"""The Barrels account web app is registered for single sign-on (ADR-0017, ADR-0057)."""

import pytest
from pydantic import SecretStr

from src.auth import app_service, apps, service
from src.auth.config import auth_settings
from src.baseline.console_guard import TRUSTED
from tests.auth.test_app_handoff import (
    _account_session,
    _redeem,
    _start,
    _state,
)


@pytest.fixture
async def seeded(monkeypatch, db_async):
    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db_async)
    monkeypatch.setattr(app_service, "new_code", lambda: "123456")
    monkeypatch.setattr(app_service, "send_email", lambda **_: None)


BASE = "/api/v1/auth/apps/account"
SECRET = "account-test-client-secret"


def test_account_resolves_in_the_registry_as_a_self_service_site(monkeypatch):
    monkeypatch.setattr(auth_settings, "ACCOUNT_APP_URL", "https://account.barrels.gd/")
    app = apps.get_app("account")
    assert app is not None
    assert app.key == "account"
    assert app.label == "Barrels account"
    assert app.url == "https://account.barrels.gd"
    assert app.scope == "app"
    assert app.default_role == "account-member"
    assert app.access_permission == "app.account.access"
    assert app.self_signup is True
    assert app.callback_url == "https://account.barrels.gd/auth/callback"
    assert apps.is_app_scoped("account")


def test_account_defaults_to_the_local_port(monkeypatch):
    monkeypatch.setattr(auth_settings, "ACCOUNT_APP_URL", "http://localhost:3018")
    app = apps.get_app("account")
    assert app is not None
    assert app.url == "http://localhost:3018"


def test_account_sign_in_is_off_while_the_secret_is_empty(monkeypatch):
    monkeypatch.setattr(auth_settings, "ACCOUNT_SSO_CLIENT_SECRET", SecretStr(""))
    app = apps.get_app("account")
    assert app is not None
    assert not app.sso
    assert "account" not in {a.key for a in apps.registered_apps()}
    assert "account" in {a.key for a in apps.all_apps()}


def test_account_is_a_registered_permission_and_role():
    from src.auth.permissions import DEFAULT_ROLES, PERMISSIONS

    assert "app.account.access" in {p.key for p in PERMISSIONS}
    assert "account-member" in DEFAULT_ROLES
    assert "app.account.access" in DEFAULT_ROLES["account-member"][1]


@pytest.mark.asyncio
async def test_account_handoff_round_trip(
    async_client,
    db_async,
    seeded,
    monkeypatch,
):
    _ = seeded
    monkeypatch.setattr(auth_settings, "ACCOUNT_SSO_CLIENT_SECRET", SecretStr(SECRET))
    secret = await _account_session(db_async)
    state = _state()
    joined = await _start(async_client, secret, state, join=True, base=BASE)
    assert joined.status_code == 200, joined.text
    assert joined.json()["callback_url"].endswith("/auth/callback")
    redeemed = await _redeem(
        async_client, joined.json()["code"], state, base=BASE, secret=SECRET
    )
    assert redeemed.status_code == 200, redeemed.text
    assert redeemed.json()["session"]["app_name"] == "account"


@pytest.mark.asyncio
async def test_account_handoff_refused_with_empty_secret(
    async_client,
    db_async,
    seeded,
    monkeypatch,
):
    _ = seeded
    monkeypatch.setattr(auth_settings, "ACCOUNT_SSO_CLIENT_SECRET", SecretStr(""))
    secret = await _account_session(db_async)
    started = await _start(async_client, secret, _state(), join=True, base=BASE)
    assert started.status_code == 404
    redeemed = await _redeem(async_client, "x" * 32, _state(), base=BASE, secret=SECRET)
    assert redeemed.status_code == 404


async def _user_by_email(db_async, email):
    from sqlalchemy import select

    from src.auth.models import User

    return (
        await db_async.execute(select(User).where(User.email == email))
    ).scalar_one()


def test_only_the_account_app_skips_the_join_prompt():
    no_prompt = {app.key for app in apps.all_apps() if not app.join_prompt}
    assert no_prompt == {"account"}


@pytest.mark.asyncio
async def test_new_person_reaches_account_without_a_join_prompt(
    async_client,
    db_async,
    seeded,
    monkeypatch,
):
    """A signed-in person with no account-app membership goes straight through."""
    _ = seeded
    monkeypatch.setattr(auth_settings, "ACCOUNT_SSO_CLIENT_SECRET", SecretStr(SECRET))
    email = "newcomer@example.com"
    secret = await _account_session(db_async, email=email)
    state = _state()

    started = await _start(async_client, secret, state, join=False, base=BASE)
    assert started.status_code == 200, started.text
    redeemed = await _redeem(
        async_client, started.json()["code"], state, base=BASE, secret=SECRET
    )
    assert redeemed.status_code == 200, redeemed.text
    assert redeemed.json()["session"]["app_name"] == "account"

    user = await _user_by_email(db_async, email)
    assert await service.is_eligible_for_app(
        session=db_async, user=user, app_key="account"
    )
    # Only the account app is granted; the other self-service apps stay closed.
    assert not await service.is_eligible_for_app(
        session=db_async, user=user, app_key="events"
    )
    assert not await service.is_eligible_for_app(
        session=db_async, user=user, app_key="bookings"
    )


@pytest.mark.asyncio
async def test_staff_only_app_still_refuses_a_non_superuser(
    async_client,
    db_async,
    seeded,
    monkeypatch,
):
    """superuser_only is unchanged: a plain person is refused by Barrels admin."""
    _ = seeded
    monkeypatch.setattr(
        auth_settings, "BARRELS_ADMIN_SSO_CLIENT_SECRET", SecretStr(SECRET)
    )
    secret = await _account_session(db_async, email="plainperson@example.com")
    refused = await _start(
        async_client,
        secret,
        _state(),
        join=True,
        base="/api/v1/auth/apps/barrels-admin",
    )
    assert refused.status_code == 403
    assert "staff only" in refused.text


async def _account_handoff(async_client, secret, *, base=BASE):
    state = _state()
    started = await _start(async_client, secret, state, join=False, base=base)
    return started, state


async def _role_links(db_async, user) -> int:
    from sqlalchemy import func, select

    from src.auth.models import UserRoleLink

    return await db_async.scalar(
        select(func.count())
        .select_from(UserRoleLink)
        .where(UserRoleLink.user_id == user.id)
    )


async def _auto_grant_rows(db_async, user) -> list:
    from sqlalchemy import select

    from src.audit.models import AuditEntry

    return list(
        (
            await db_async.execute(
                select(AuditEntry).where(
                    AuditEntry.entity_id == str(user.id),
                    AuditEntry.action == "role_auto_grant",
                )
            )
        )
        .scalars()
        .all()
    )


@pytest.mark.asyncio
async def test_skipped_join_grant_is_audited_once_with_ids_only(
    async_client,
    db_async,
    seeded,
    monkeypatch,
):
    _ = seeded
    monkeypatch.setattr(auth_settings, "ACCOUNT_SSO_CLIENT_SECRET", SecretStr(SECRET))
    email = "auditnewcomer@example.com"
    secret = await _account_session(db_async, email=email)
    user = await _user_by_email(db_async, email)

    started, _state = await _account_handoff(async_client, secret)
    assert started.status_code == 200, started.text
    rows = await _auto_grant_rows(db_async, user)
    assert len(rows) == 1
    row = rows[0]
    assert row.entity_type == "account"
    assert row.record_type == "account_membership"
    assert row.actor_user_id == user.id
    assert len(row.action) <= 20
    fields = {change["field"]: change["new"] for change in row.changes}
    assert fields == {"app": "account", "role": "account-member"}
    assert email not in str(row.changes)

    # A later sign-in finds the link already there: no second row.
    again, _ = await _account_handoff(async_client, secret)
    assert again.status_code == 200, again.text
    assert len(await _auto_grant_rows(db_async, user)) == 1


@pytest.mark.asyncio
async def test_inactive_person_gets_no_account_role_through_the_skipped_prompt(
    async_client,
    db_async,
    seeded,
    monkeypatch,
):
    _ = seeded
    monkeypatch.setattr(auth_settings, "ACCOUNT_SSO_CLIENT_SECRET", SecretStr(SECRET))
    email = "inactive@example.com"
    secret = await _account_session(db_async, email=email)
    user = await _user_by_email(db_async, email)
    user.is_active = False
    await db_async.commit()

    started, _ = await _account_handoff(async_client, secret)
    assert started.status_code == 401
    assert await _role_links(db_async, user) == 0
    assert await _auto_grant_rows(db_async, user) == []


@pytest.mark.asyncio
async def test_pending_password_setup_without_verified_email_gets_no_role(
    async_client,
    db_async,
    seeded,
    monkeypatch,
):
    _ = seeded
    monkeypatch.setattr(auth_settings, "ACCOUNT_SSO_CLIENT_SECRET", SecretStr(SECRET))
    email = "pendingsetup@example.com"
    secret = await _account_session(db_async, email=email)
    user = await _user_by_email(db_async, email)
    user.password_setup_pending = True
    user.email_verified_at = None
    await db_async.commit()

    started, _ = await _account_handoff(async_client, secret)
    assert started.status_code == 403
    assert "can't sign in" in started.text
    assert await _role_links(db_async, user) == 0
    assert await _auto_grant_rows(db_async, user) == []
    assert not await service.is_eligible_for_app(
        session=db_async, user=user, app_key="account"
    )


async def _former_employee(db_async, user, *, department_id: str):
    """An employment record that has ended: TERMINATED, last day yesterday."""
    from datetime import timedelta

    from src.hr.models import EmploymentStatus
    from src.utils.timezones import local_today
    from tests.factories import make_department, make_employee

    await make_department(db_async, department_id)
    record = await make_employee(db_async, user=user, department_id=department_id)
    record.status = EmploymentStatus.TERMINATED
    record.end_date = local_today() - timedelta(days=1)
    await db_async.commit()
    return record


@pytest.mark.asyncio
async def test_former_employee_gets_the_account_role_through_the_skipped_prompt(
    async_client,
    db_async,
    seeded,
    monkeypatch,
):
    """#2361 (ADR-0057): the account app is every person's own account, so ended
    employment no longer blocks the skipped-Join grant. This test replaces
    ``test_ended_employment_gets_no_account_role_through_the_skipped_prompt``,
    which asserted the old refusal (403, no link)."""
    _ = seeded
    monkeypatch.setattr(auth_settings, "ACCOUNT_SSO_CLIENT_SECRET", SecretStr(SECRET))
    email = "formerstaff@example.com"
    secret = await _account_session(db_async, email=email)
    user = await _user_by_email(db_async, email)
    await _former_employee(db_async, user, department_id="dept_account_test")

    started, state = await _account_handoff(async_client, secret)
    assert started.status_code == 200, started.text
    redeemed = await _redeem(
        async_client, started.json()["code"], state, base=BASE, secret=SECRET
    )
    assert redeemed.status_code == 200, redeemed.text
    assert await _role_links(db_async, user) == 1
    assert len(await _auto_grant_rows(db_async, user)) == 1
    assert await service.is_eligible_for_app(
        session=db_async, user=user, app_key="account"
    )


@pytest.mark.asyncio
async def test_ending_employment_keeps_the_account_app_and_ends_staff_roles(
    async_client,
    db_async,
    seeded,
    monkeypatch,
):
    """#2361: ending employment removes staff roles only. The former employee
    still signs in to the account app and may delete their account there."""
    from datetime import timedelta

    from src.auth.access import effective_roles
    from src.auth.eligibility import eligible_user_ids_for_app
    from src.auth.models import RoleAssignmentScope
    from src.baseline import employment_status
    from src.hr.models import EmploymentStatus
    from src.utils.timezones import local_today
    from tests.factories import (
        assign_role,
        make_department,
        make_employee,
        make_role_with_permission,
    )

    _ = seeded
    monkeypatch.setattr(auth_settings, "ACCOUNT_SSO_CLIENT_SECRET", SecretStr(SECRET))
    email = "leavingstaff@example.com"
    secret = await _account_session(db_async, email=email)
    user = await _user_by_email(db_async, email)
    await make_department(db_async, "dept_account_leaver")
    record = await make_employee(
        db_async, user=user, department_id="dept_account_leaver"
    )
    staff_role, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    await assign_role(
        db_async,
        user=user,
        role=staff_role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id="dept_account_leaver",
    )

    # Signed in to the account app while employed: the default role is granted.
    first, _ = await _account_handoff(async_client, secret)
    assert first.status_code == 200, first.text

    # HR ends the employment; the last day was yesterday.
    await employment_status.set_employment_status(
        session=db_async,
        employment=record,
        status=EmploymentStatus.TERMINATED,
        organisation_wide=True,
        console_guard=TRUSTED,
    )
    record.end_date = local_today() - timedelta(days=1)
    await db_async.commit()

    role_names = {role.name for role in await effective_roles(db_async, user)}
    assert "account-member" in role_names
    assert staff_role.name not in role_names
    assert await service.is_eligible_for_app(
        session=db_async, user=user, app_key="account"
    )
    assert user.id in await eligible_user_ids_for_app(
        session=db_async, users=[user], app_key="account"
    )

    started, state = await _account_handoff(async_client, secret)
    assert started.status_code == 200, started.text
    redeemed = await _redeem(
        async_client, started.json()["code"], state, base=BASE, secret=SECRET
    )
    assert redeemed.status_code == 200, redeemed.text
    headers = {"Authorization": f"Bearer {redeemed.json()['access_token']}"}

    me = await async_client.get("/api/v1/auth/users/me/profile", headers=headers)
    assert me.status_code == 200, me.text
    deleted = await async_client.request(
        "DELETE", "/api/v1/auth/users/me", headers=headers, json={}
    )
    assert deleted.status_code == 200, deleted.text
    await db_async.refresh(user)
    assert user.is_active is False


@pytest.mark.asyncio
async def test_ended_employment_still_blocks_other_plain_role_links(
    db_async,
    seeded,
):
    """Only the account app's role is exempt: other old plain links still end."""
    from src.auth.access import effective_roles
    from tests.factories import make_role_with_permission

    _ = seeded
    from src.auth.models import UserRoleLink

    email = "formerlinked@example.com"
    await _account_session(db_async, email=email)
    user = await _user_by_email(db_async, email)
    from sqlalchemy import select

    from src.auth.models import Role

    legacy, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    bookings = await db_async.scalar(select(Role).where(Role.name == "bookings-member"))
    db_async.add(UserRoleLink(user_id=user.id, role_id=legacy.id))
    db_async.add(UserRoleLink(user_id=user.id, role_id=bookings.id))
    await db_async.commit()
    await _former_employee(db_async, user, department_id="dept_account_legacy")

    names = {role.name for role in await effective_roles(db_async, user)}
    assert legacy.name not in names
    assert not await service.is_eligible_for_app(
        session=db_async, user=user, app_key="bookings"
    )


@pytest.mark.asyncio
async def test_account_sign_in_leaves_a_pending_staff_request_untouched(
    async_client,
    db_async,
    seeded,
    monkeypatch,
):
    from src.utils.datetime import utc_now

    _ = seeded
    monkeypatch.setattr(auth_settings, "ACCOUNT_SSO_CLIENT_SECRET", SecretStr(SECRET))
    email = "pendingstaff@example.com"
    secret = await _account_session(db_async, email=email)
    user = await _user_by_email(db_async, email)
    requested_at = utc_now().replace(microsecond=0)
    user.registration_pending = True
    user.staff_access_requested_at = requested_at
    await db_async.commit()

    started, _ = await _account_handoff(async_client, secret)
    assert started.status_code == 200, started.text
    await db_async.refresh(user)
    assert user.registration_pending is True
    assert user.staff_access_requested_at.replace(microsecond=0) == requested_at
    # Still not staff: the request is waiting, and the account app does not decide it.
    assert not service.is_staff_eligible(user)


def test_account_member_carries_only_the_account_app_permission():
    """#2361 guard: ``account-member`` outlives ended employment, so it must never
    carry a staff permission that would then survive offboarding."""
    from src.auth.permissions import DEFAULT_ROLES

    assert set(DEFAULT_ROLES["account-member"][1]) == {"app.account.access"}


async def _account_member_assignment(db_async, user, *, department_id: str):
    from sqlalchemy import select

    from src.auth.models import Role, RoleAssignmentScope, UserRoleAssignment
    from tests.factories import make_department

    await make_department(db_async, department_id)
    role = await db_async.scalar(select(Role).where(Role.name == "account-member"))
    assignment = UserRoleAssignment(
        organisation_id="gaa",
        user_id=user.id,
        role_id=role.id,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department_id,
    )
    db_async.add(assignment)
    await db_async.commit()
    return assignment


@pytest.mark.asyncio
async def test_department_scoped_account_member_survives_ended_employment(
    db_async,
    seeded,
):
    from src.auth.access import effective_roles
    from src.auth.policy import active_assignments_of
    from src.baseline import employment_status
    from src.hr.models import EmploymentStatus

    _ = seeded
    email = "scopedaccount@example.com"
    await _account_session(db_async, email=email)
    user = await _user_by_email(db_async, email)
    from tests.factories import make_department, make_employee

    await make_department(db_async, "dept_account_scoped")
    record = await make_employee(
        db_async, user=user, department_id="dept_account_scoped"
    )
    assignment = await _account_member_assignment(
        db_async, user, department_id="dept_account_scoped"
    )

    await employment_status.set_employment_status(
        session=db_async,
        employment=record,
        status=EmploymentStatus.TERMINATED,
        organisation_wide=True,
        console_guard=TRUSTED,
    )
    await db_async.commit()

    await db_async.refresh(assignment)
    assert assignment.effective_to is None
    live = await active_assignments_of(session=db_async, user_ids=[user.id])
    assert assignment.id in {row.id for row in live}
    assert "account-member" in {r.name for r in await effective_roles(db_async, user)}


@pytest.mark.asyncio
async def test_deactivated_account_has_no_live_account_member_assignment(
    db_async,
    seeded,
):
    from src.auth.access import effective_roles
    from src.auth.policy import active_assignments_of

    _ = seeded
    email = "deactivatedaccount@example.com"
    await _account_session(db_async, email=email)
    user = await _user_by_email(db_async, email)
    assignment = await _account_member_assignment(
        db_async, user, department_id="dept_account_deactivated"
    )
    user.is_active = False
    await db_async.commit()

    live = await active_assignments_of(session=db_async, user_ids=[user.id])
    assert assignment.id not in {row.id for row in live}
    assert "account-member" not in {
        r.name for r in await effective_roles(db_async, user)
    }


async def _redeem_events(async_client, started, state):
    return await _redeem(
        async_client,
        started.json()["code"],
        state,
        base="/api/v1/auth/apps/events",
        secret=SECRET,
    )


@pytest.mark.asyncio
async def test_self_service_app_lets_everyone_straight_in(
    async_client,
    db_async,
    seeded,
    monkeypatch,
):
    """#3081: no Join page. Nothing is granted on the start; the app's redeem
    (which needs the state only the app holds) joins and audits once."""
    _ = seeded
    monkeypatch.setattr(auth_settings, "EVENTS_SSO_CLIENT_SECRET", SecretStr(SECRET))
    email = "straightin@example.com"
    secret = await _account_session(db_async, email=email)
    user = await _user_by_email(db_async, email)
    base = "/api/v1/auth/apps/events"
    state = _state()

    started = await _start(async_client, secret, state, join=False, base=base)
    assert started.status_code == 200, started.text
    # A link someone else wrote can start a handoff but joins nobody.
    assert not await service.is_eligible_for_app(
        session=db_async, user=user, app_key="events"
    )
    assert await _auto_grant_rows(db_async, user) == []

    redeemed = await _redeem_events(async_client, started, state)
    assert redeemed.status_code == 200, redeemed.text
    assert redeemed.json()["session"]["app_name"] == "events"
    await db_async.refresh(user)
    assert await service.is_eligible_for_app(
        session=db_async, user=user, app_key="events"
    )
    rows = await _auto_grant_rows(db_async, user)
    assert len(rows) == 1
    assert {c["field"]: c["new"] for c in rows[0].changes}["app"] == "events"


@pytest.mark.asyncio
async def test_a_wrong_state_never_joins(async_client, db_async, seeded, monkeypatch):
    _ = seeded
    monkeypatch.setattr(auth_settings, "EVENTS_SSO_CLIENT_SECRET", SecretStr(SECRET))
    email = "wrongstate@example.com"
    secret = await _account_session(db_async, email=email)
    user = await _user_by_email(db_async, email)
    started = await _start(
        async_client,
        secret,
        _state(),
        join=False,
        base="/api/v1/auth/apps/events",
    )
    redeemed = await _redeem_events(async_client, started, _state())
    assert redeemed.status_code == 400
    assert not await service.is_eligible_for_app(
        session=db_async, user=user, app_key="events"
    )
    assert await _auto_grant_rows(db_async, user) == []


@pytest.mark.asyncio
async def test_an_inactive_person_is_refused_before_any_code_is_issued(
    async_client, db_async, seeded, monkeypatch
):
    _ = seeded
    monkeypatch.setattr(auth_settings, "EVENTS_SSO_CLIENT_SECRET", SecretStr(SECRET))
    email = "pendingpw@example.com"
    secret = await _account_session(db_async, email=email)
    user = await _user_by_email(db_async, email)
    user.password_setup_pending = True
    user.email_verified_at = None
    await db_async.commit()
    started = await _start(
        async_client,
        secret,
        _state(),
        join=False,
        base="/api/v1/auth/apps/events",
    )
    assert started.status_code == 403
    assert await _role_links(db_async, user) == 0
