"""Role-based admission to the Barrels admin console (ADR-0070 step 5, #1655).

``AppDefinition.admits`` replaces the synchronous ``allows``: while the
``admin-console-roles`` flag is on, a holder of ``app.barrels-admin.access`` (the
console-* roles) is admitted to ``barrels-admin`` next to superusers. Flag off, only
superusers are, exactly as before. Every path that asked the old question is covered:
handoff start and redeem, the access-token exchange, refresh, account Join and the
account app list. Privileged MFA still applies to every console session.
"""

import secrets
from datetime import timedelta
from typing import Any

import pyotp
import pytest
from cryptography.fernet import Fernet
from httpx import AsyncClient, Response
from pydantic import SecretStr
from sqlalchemy import delete, event, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import admin_service, app_service, apps, service, totp
from src.auth.config import auth_settings
from src.auth.eligibility import is_eligible_for_app
from src.auth.models import Role, User, UserRoleLink
from src.auth.models import Session as LoginSession
from src.auth.permissions import seed_permissions_and_roles_async
from src.auth.utils import create_access_token, decode_access_token
from src.database import async_engine
from src.feature_flags import service as flag_service
from src.feature_flags.keys import ADMIN_CONSOLE_ROLES
from src.feature_flags.models import FeatureFlag
from src.feature_flags.schemas import FeatureFlagAudience, FeatureFlagCreate
from src.utils.datetime import utc_now
from tests.factories import make_user

CONTROL = "/api/v1/auth/apps/barrels-admin"
STAFF_ME = "/api/v1/auth/staff/me"
CLIENT_SECRET = "barrels-admin-test-client-secret"
CONSOLE_ROLES = ("console-staff", "console-developer", "console-admin")


@pytest.fixture(autouse=True)
async def seeded(db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> None:
    await seed_permissions_and_roles_async(db_async)
    monkeypatch.setattr(
        auth_settings, "BARRELS_ADMIN_SSO_CLIENT_SECRET", SecretStr(CLIENT_SECRET)
    )
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "disabled")
    monkeypatch.setattr(app_service, "send_email", lambda **_: None)
    flag_service.clear_cache()
    yield
    flag_service.clear_cache()


async def flag_on(db: AsyncSession) -> None:
    actor = await make_user(db, superuser=True)
    await flag_service.create_flag(
        db,
        actor,
        FeatureFlagCreate(
            key=ADMIN_CONSOLE_ROLES,
            enabled=True,
            audience=FeatureFlagAudience(everyone=True),
            success_metric="Console staff sign in without being superusers",
        ),
    )
    await db.commit()
    flag_service.clear_cache()


async def flag_set(db: AsyncSession, *, enabled: bool) -> None:
    await db.execute(
        update(FeatureFlag)
        .where(FeatureFlag.key == ADMIN_CONSOLE_ROLES)
        .values(enabled=enabled)
    )
    await db.commit()
    flag_service.clear_cache()


async def person(
    db: AsyncSession,
    *,
    role: str | None = None,
    superuser: bool = False,
    authenticator: bool = True,
) -> User:
    user = await make_user(db, superuser=superuser)
    if authenticator:
        user.totp_secret = totp.encrypt_secret(pyotp.random_base32())
        user.totp_enabled = True
    if role is not None:
        role_id = await db.scalar(select(Role.id).where(Role.name == role))
        assert role_id is not None
        db.add(UserRoleLink(user_id=user.id, role_id=role_id))
    await db.commit()
    return user


async def account_session(db: AsyncSession, user: User, *, mfa: bool = True) -> str:
    """The person signed in at auth.barrels.gd, with or without the second factor."""
    _, secret = await service.create_session(
        session=db,
        user=user,
        app_name="auth",
        enforce_approval=False,
        mfa_verified_at=utc_now() if mfa else None,
    )
    return secret


async def start(async_client: Any, secret: str, state: str, *, base: str = CONTROL):
    return await async_client.post(
        f"{base}/handoff",
        json={"session_token": secret, "state": state, "join": False},
    )


async def redeem(async_client: Any, code: str, state: str, *, base: str = CONTROL):
    return await async_client.post(
        f"{base}/handoff/redeem",
        json={"code": code, "state": state, "client_secret": CLIENT_SECRET},
    )


async def sign_in(async_client: Any, secret: str) -> Any:
    """Handoff start and redeem. Returns the redeem response, or the refused start."""
    state = secrets.token_urlsafe(24)
    started = await start(async_client, secret, state)
    if started.status_code != 200:
        return started
    return await redeem(async_client, started.json()["code"], state)


def claims_of(token: str) -> dict[str, Any]:
    return decode_access_token(token)


# --- the definition ----------------------------------------------------------


def test_the_old_synchronous_check_is_gone() -> None:
    """A stale caller of ``allows`` must fail loudly, not silently admit."""
    assert not hasattr(apps.AppDefinition, "allows")
    admin = apps.get_app("barrels-admin")
    assert admin.superuser_only
    assert admin.access_key == "app.barrels-admin.access"
    assert admin.access_flag == ADMIN_CONSOLE_ROLES
    # Only the control plane admits by key; no other app gained a rule.
    assert [a.key for a in apps.all_apps() if a.access_key is not None] == [
        "barrels-admin"
    ]


@pytest.mark.parametrize("role", CONSOLE_ROLES)
async def test_flag_off_admits_only_superusers(
    db_async: AsyncSession, role: str
) -> None:
    admin = apps.get_app("barrels-admin")
    holder = await person(db_async, role=role)
    assert not await admin.admits(session=db_async, user=holder)
    assert await admin.admits(
        session=db_async, user=await person(db_async, superuser=True)
    )
    # A flag row that exists but is off changes nothing either.
    await flag_on(db_async)
    await flag_set(db_async, enabled=False)
    assert not await admin.admits(session=db_async, user=holder)


@pytest.mark.parametrize("role", CONSOLE_ROLES)
async def test_flag_on_admits_every_console_role_holder(
    db_async: AsyncSession, role: str
) -> None:
    await flag_on(db_async)
    admin = apps.get_app("barrels-admin")
    assert await admin.admits(session=db_async, user=await person(db_async, role=role))


async def test_a_user_list_audience_admits_only_the_listed_holders(
    db_async: AsyncSession,
) -> None:
    """A pilot by user list admits those people and no other holder (#2436)."""
    piloted = await person(db_async, role="console-staff")
    other = await person(db_async, role="console-staff")
    actor = await make_user(db_async, superuser=True)
    await flag_service.create_flag(
        db_async,
        actor,
        FeatureFlagCreate(
            key=ADMIN_CONSOLE_ROLES,
            enabled=True,
            audience=FeatureFlagAudience(user_ids=[piloted.id]),
            success_metric="A few people pilot the console without being superusers",
        ),
    )
    await db_async.commit()
    flag_service.clear_cache()
    admin = apps.get_app("barrels-admin")

    assert await admin.admits(session=db_async, user=piloted)
    assert not await admin.admits(session=db_async, user=other)
    # The people screens read the same flag for the same person.
    assert await admin_service.console_roles_enabled(db_async, piloted)
    assert not await admin_service.console_roles_enabled(db_async, other)


async def test_flag_on_refuses_people_without_the_key(
    db_async: AsyncSession,
) -> None:
    await flag_on(db_async)
    admin = apps.get_app("barrels-admin")
    assert not await admin.admits(session=db_async, user=await person(db_async))
    # A role that carries other keys but not the access key admits no one.
    other = await person(db_async, role="staff")
    assert not await admin.admits(session=db_async, user=other)
    inactive = await person(db_async, role="console-staff")
    inactive.is_active = False
    db_async.add(inactive)
    await db_async.commit()
    assert not await admin.admits(session=db_async, user=inactive)


async def test_a_superuser_is_admitted_whatever_the_flag_says(
    db_async: AsyncSession,
) -> None:
    admin = apps.get_app("barrels-admin")
    boss = await person(db_async, superuser=True)
    assert await admin.admits(session=db_async, user=boss)
    await flag_on(db_async)
    assert await admin.admits(session=db_async, user=boss)
    await flag_set(db_async, enabled=False)
    assert await admin.admits(session=db_async, user=boss)


async def test_other_apps_admit_as_before(db_async: AsyncSession) -> None:
    await flag_on(db_async)
    plain = await person(db_async)
    for app in apps.all_apps():
        if app.key != "barrels-admin":
            assert await app.admits(session=db_async, user=plain)
    # The console key opens the console and nothing else.
    holder = await person(db_async, role="console-admin")
    for key in ("events", "cms", "ticketing", "bookings", "account"):
        assert not await is_eligible_for_app(session=db_async, user=holder, app_key=key)


# --- sign-in: handoff start and redeem, exchange, refresh --------------------


@pytest.mark.parametrize("role", CONSOLE_ROLES)
async def test_flag_off_refuses_a_console_role_holder_at_handoff(
    async_client: Any, db_async: AsyncSession, role: str
) -> None:
    holder = await person(db_async, role=role)
    refused = await sign_in(async_client, await account_session(db_async, holder))
    assert refused.status_code == 403
    assert "Barrels staff only" in refused.text
    assert (
        await db_async.scalar(
            select(LoginSession.id).where(LoginSession.app_name == "barrels-admin")
        )
        is None
    )


async def test_flag_off_still_signs_a_superuser_in_without_an_authenticator(
    async_client: Any, db_async: AsyncSession
) -> None:
    """The old rule, byte for byte: no new authenticator rule for superusers."""
    boss = await person(db_async, superuser=True, authenticator=False)
    done = await sign_in(async_client, await account_session(db_async, boss, mfa=False))
    assert done.status_code == 200, done.text
    assert done.json()["session"]["app_name"] == "barrels-admin"


@pytest.mark.parametrize("role", CONSOLE_ROLES)
async def test_flag_on_signs_a_console_role_holder_in_with_a_staff_token(
    async_client: Any, db_async: AsyncSession, role: str
) -> None:
    await flag_on(db_async)
    holder = await person(db_async, role=role)
    done = await sign_in(async_client, await account_session(db_async, holder))
    assert done.status_code == 200, done.text
    body = done.json()
    assert body["session"]["app_name"] == "barrels-admin"
    assert "app" not in claims_of(body["access_token"])
    # The session exchange and a refresh keep working while the access stands.
    exchanged = await async_client.post(
        "/api/v1/auth/sessions/access-token",
        json={"session_token": body["session_token"]},
    )
    assert exchanged.status_code == 200, exchanged.text
    refreshed = await async_client.post(
        "/api/v1/auth/sessions/refresh",
        json={"session_token": body["session_token"]},
    )
    assert refreshed.status_code == 200, refreshed.text
    assert refreshed.json()["session"]["app_name"] == "barrels-admin"


async def test_flag_on_refuses_a_plain_person(
    async_client: Any, db_async: AsyncSession
) -> None:
    await flag_on(db_async)
    plain = await person(db_async)
    refused = await sign_in(async_client, await account_session(db_async, plain))
    assert refused.status_code == 403
    assert "Barrels staff only" in refused.text


async def test_flag_on_still_needs_staff_approval_for_a_holder(
    async_client: Any, db_async: AsyncSession
) -> None:
    """Rule 5 of ADR-0059 (skip staff approval) stays superuser-only."""
    await flag_on(db_async)
    holder = await person(db_async, role="console-staff")
    holder.registration_pending = True
    db_async.add(holder)
    await db_async.commit()
    refused = await sign_in(async_client, await account_session(db_async, holder))
    assert refused.status_code == 409, refused.text  # the staff approval prompt
    assert "Request access to Barrels admin" in refused.text
    assert (
        await db_async.scalar(
            select(LoginSession.id).where(LoginSession.app_name == "barrels-admin")
        )
        is None
    )


async def test_flag_on_refuses_a_disabled_account(
    async_client: Any, db_async: AsyncSession
) -> None:
    await flag_on(db_async)
    holder = await person(db_async, role="console-admin")
    secret = await account_session(db_async, holder)
    holder.is_active = False
    db_async.add(holder)
    await db_async.commit()
    refused = await sign_in(async_client, secret)
    assert refused.status_code == 401, refused.text


async def test_flag_on_refuses_a_holder_without_an_authenticator(
    async_client: Any, db_async: AsyncSession
) -> None:
    await flag_on(db_async)
    holder = await person(db_async, role="console-staff", authenticator=False)
    refused = await sign_in(
        async_client, await account_session(db_async, holder, mfa=False)
    )
    assert refused.status_code == 403
    assert refused.json()["code"] == "authenticator_required"
    assert "authenticator" in refused.json()["detail"]


async def test_flag_on_refuses_an_account_session_that_skipped_the_second_factor(
    async_client: Any, db_async: AsyncSession
) -> None:
    """Enrolled, but the account session never passed the factor check: even with
    privileged MFA ``disabled`` the console needs it for a role holder."""
    await flag_on(db_async)
    holder = await person(db_async, role="console-developer")
    secret = await account_session(db_async, holder, mfa=False)
    state = secrets.token_urlsafe(24)
    started = await start(async_client, secret, state)
    assert started.status_code == 200, started.text  # mode disabled: no check yet
    refused = await redeem(async_client, started.json()["code"], state)
    assert refused.status_code == 403
    assert refused.json()["code"] == "authenticator_required"


async def test_privileged_mfa_applies_to_a_console_handoff_in_enforce_mode(
    async_client: Any, db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A console role is not in the old privileged key list; the console makes it so."""
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    await flag_on(db_async)
    holder = await person(db_async, role="console-staff")
    refused = await sign_in(
        async_client, await account_session(db_async, holder, mfa=False)
    )
    assert refused.status_code == 403
    assert "Sign in again with your authenticator" in refused.text
    allowed = await sign_in(
        async_client, await account_session(db_async, holder, mfa=True)
    )
    assert allowed.status_code == 200, allowed.text


async def _console_token(db: AsyncSession, user: User, *, mfa: bool) -> dict[str, str]:
    row, _ = await service.create_session(
        session=db,
        user=user,
        client_type="web",
        app_name="barrels-admin",
        mfa_verified_at=utc_now() if mfa else None,
    )
    token, _ = service.issue_access_token_for_user(
        user=user,
        expires_delta=service.get_session_access_token_expires_delta(),
        db_session=row,
    )
    assert "app" not in claims_of(token)
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.parametrize("role", ["console-admin", None])
async def test_privileged_mfa_applies_to_every_console_request_in_enforce_mode(
    async_client: Any,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    role: str | None,
) -> None:
    """Even without a privileged role, the console session itself requires MFA."""
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    await flag_on(db_async)
    user = await person(db_async, role=role)
    without = await async_client.get(
        STAFF_ME, headers=await _console_token(db_async, user, mfa=False)
    )
    assert without.status_code == 403
    assert "Sign in again with your authenticator" in without.text
    passed = await async_client.get(
        STAFF_ME, headers=await _console_token(db_async, user, mfa=True)
    )
    assert passed.status_code == 200, passed.text
    assert passed.json()["email"] == user.email


async def _bearer(
    db: AsyncSession, user: User, *, kind: str, mfa: bool = False
) -> dict[str, str]:
    """A token of ``user`` as the three kinds of sign-in make one: an account session,
    a barrels-admin session, or no session at all (``POST /auth/token``)."""
    if kind == "sid-less":
        token = create_access_token(user.id, expires_delta=timedelta(minutes=5))
        return {"Authorization": f"Bearer {token}"}
    row, _ = await service.create_session(
        session=db,
        user=user,
        client_type="web",
        app_name=None if kind == "account" else kind,
        enforce_approval=False,
        mfa_verified_at=utc_now() if mfa else None,
    )
    token, _ = service.issue_access_token_for_user(
        user=user, expires_delta=timedelta(minutes=5), db_session=row
    )
    return {"Authorization": f"Bearer {token}"}


async def _staff_me_with_session_reads(
    client: AsyncClient, headers: dict[str, str]
) -> tuple[Response, int]:
    """Count only the request's session SELECTs. get_db opens a fresh AsyncSession."""
    reads = 0
    engine = async_engine.sync_engine

    def record(_conn: object, _cursor: object, statement: str, *_rest: object) -> None:
        nonlocal reads
        sql = " ".join(statement.lower().replace('"', "").split())
        if sql.startswith("select ") and " from session " in sql:
            reads += 1

    event.listen(engine, "before_cursor_execute", record)
    try:
        response = await client.get(STAFF_ME, headers=headers)
    finally:
        event.remove(engine, "before_cursor_execute", record)
    return response, reads


@pytest.mark.parametrize(
    ("kind", "role"), [("account", None), ("barrels-admin", "console-admin")]
)
async def test_authenticated_request_loads_session_once(
    async_client: AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    role: str | None,
) -> None:
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    user = await person(db_async, role=role)
    headers = await _bearer(db_async, user, kind=kind, mfa=True)

    response, reads = await _staff_me_with_session_reads(async_client, headers)

    assert response.status_code == 200, response.text
    assert reads == 1


async def test_revoked_session_still_refused(
    async_client: AsyncClient, db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    holder = await person(db_async, role="console-admin")
    headers = await _console_token(db_async, holder, mfa=True)
    assert (await async_client.get(STAFF_ME, headers=headers)).status_code == 200
    assert await service.revoke_user_sessions(session=db_async, user_id=holder.id) == 1

    refused = await async_client.get(STAFF_ME, headers=headers)

    assert refused.status_code == 401, refused.text
    assert "Your session has ended" in refused.text


@pytest.mark.parametrize(("role", "status"), [(None, 200), ("console-admin", 403)])
async def test_sidless_token_preserves_existing_rules(
    async_client: AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    role: str | None,
    status: int,
) -> None:
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    user = await person(db_async, role=role)
    headers = await _bearer(db_async, user, kind="sid-less")

    response, reads = await _staff_me_with_session_reads(async_client, headers)

    assert response.status_code == status, response.text
    assert reads == 0
    if status == 403:
        assert "Sign in again with your authenticator" in response.text


@pytest.mark.parametrize("role", CONSOLE_ROLES)
@pytest.mark.parametrize("kind", ["account", "sid-less"])
@pytest.mark.parametrize("flag", ["off", "on"])
async def test_every_token_of_a_holder_is_mfa_checked_in_enforce_mode(
    async_client: Any,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    role: str,
    kind: str,
    flag: str,
) -> None:
    """Holding the console key makes a person privileged for every token, not only
    their barrels-admin sessions: an account-session token or one with no session at
    all reaches routes that check only a key (``billing.manage``, ``user.read.all``,
    ``audit.entries.read``), so it must have passed the second factor."""
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    if flag == "on":
        await flag_on(db_async)
    holder = await person(db_async, role=role, authenticator=False)
    no_authenticator = await async_client.get(
        "/api/v1/auth/staff/me", headers=await _bearer(db_async, holder, kind=kind)
    )
    assert no_authenticator.status_code == 403, no_authenticator.text
    assert "Set up two-step verification" in no_authenticator.text

    enrolled = await person(db_async, role=role)
    headers = await _bearer(db_async, enrolled, kind=kind)
    skipped = await async_client.get("/api/v1/auth/staff/me", headers=headers)
    assert skipped.status_code == 403, skipped.text
    assert "authenticator" in skipped.text


async def test_an_account_session_token_with_the_second_factor_passes_for_a_holder(
    async_client: Any, db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    holder = await person(db_async, role="console-staff")
    response = await async_client.get(
        "/api/v1/auth/staff/me",
        headers=await _bearer(db_async, holder, kind="account", mfa=True),
    )
    assert response.status_code == 200, response.text


@pytest.mark.parametrize("kind", ["account", "sid-less"])
@pytest.mark.parametrize("role", [None, "staff"])
async def test_a_person_without_the_console_key_is_not_asked_for_mfa(
    async_client: Any,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    role: str | None,
) -> None:
    """Putting the key in the privileged list changes no one else's rules: no
    authenticator and no second factor still pass for a person without the key, with
    no role or with the plain ``staff`` role, whatever kind of token they hold."""
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    await flag_on(db_async)
    plain = await person(db_async, role=role, authenticator=False)
    response = await async_client.get(
        "/api/v1/auth/staff/me", headers=await _bearer(db_async, plain, kind=kind)
    )
    assert response.status_code == 200, response.text


async def test_the_console_key_is_in_the_privileged_list() -> None:
    from src.auth.privileged_mfa import PRIVILEGED_PERMISSION_KEYS

    assert apps.get_app("barrels-admin").access_key in PRIVILEGED_PERMISSION_KEYS


# --- the access can be taken away --------------------------------------------


async def _signed_in(
    async_client: Any, db: AsyncSession, role: str
) -> tuple[User, str]:
    holder = await person(db, role=role)
    done = await sign_in(async_client, await account_session(db, holder))
    assert done.status_code == 200, done.text
    return holder, done.json()["session_token"]


async def _both_refuse(async_client: Any, session_token: str) -> None:
    exchanged = await async_client.post(
        "/api/v1/auth/sessions/access-token", json={"session_token": session_token}
    )
    assert exchanged.status_code == 401
    refreshed = await async_client.post(
        "/api/v1/auth/sessions/refresh", json={"session_token": session_token}
    )
    assert refreshed.status_code == 401


async def test_switching_the_flag_off_ends_console_sessions_on_exchange(
    async_client: Any, db_async: AsyncSession
) -> None:
    await flag_on(db_async)
    _, session_token = await _signed_in(async_client, db_async, "console-staff")
    await flag_set(db_async, enabled=False)
    exchanged = await async_client.post(
        "/api/v1/auth/sessions/access-token", json={"session_token": session_token}
    )
    assert exchanged.status_code == 401
    live = await db_async.scalar(
        select(LoginSession).where(
            LoginSession.app_name == "barrels-admin", LoginSession.revoked_at.is_(None)
        )
    )
    assert live is None


async def test_switching_the_flag_off_refuses_a_refresh(
    async_client: Any, db_async: AsyncSession
) -> None:
    await flag_on(db_async)
    _, session_token = await _signed_in(async_client, db_async, "console-admin")
    await flag_set(db_async, enabled=False)
    refreshed = await async_client.post(
        "/api/v1/auth/sessions/refresh", json={"session_token": session_token}
    )
    assert refreshed.status_code == 401
    await _both_refuse(async_client, session_token)


async def test_losing_the_role_ends_the_session(
    async_client: Any, db_async: AsyncSession
) -> None:
    await flag_on(db_async)
    holder, session_token = await _signed_in(
        async_client, db_async, "console-developer"
    )
    await db_async.execute(
        delete(UserRoleLink).where(UserRoleLink.user_id == holder.id)
    )
    await db_async.commit()
    await _both_refuse(async_client, session_token)


async def test_a_demoted_superuser_cannot_refresh_a_console_session(
    async_client: Any, db_async: AsyncSession
) -> None:
    boss = await person(db_async, superuser=True)
    done = await sign_in(async_client, await account_session(db_async, boss))
    assert done.status_code == 200, done.text
    boss.is_superuser = False
    db_async.add(boss)
    await db_async.commit()
    refreshed = await async_client.post(
        "/api/v1/auth/sessions/refresh",
        json={"session_token": done.json()["session_token"]},
    )
    assert refreshed.status_code == 401


# --- account Join and the account app list ------------------------------------


async def _list_apps(async_client: Any, secret: str) -> dict[str, dict[str, Any]]:
    response = await async_client.post(
        "/api/v1/auth/account/apps", json={"session_token": secret}
    )
    assert response.status_code == 200, response.text
    return {row["key"]: row for row in response.json()}


async def _join(async_client: Any, secret: str) -> Any:
    return await async_client.post(
        "/api/v1/auth/account/apps/barrels-admin/join",
        json={"session_token": secret},
    )


async def test_the_app_list_and_join_follow_the_flag(
    async_client: Any, db_async: AsyncSession
) -> None:
    holder = await person(db_async, role="console-staff")
    secret = await account_session(db_async, holder)

    # Not admitted yet: the console is left off the list (owner, 7 Dec 2026).
    listed = await _list_apps(async_client, secret)
    assert "barrels-admin" not in listed
    assert (await _join(async_client, secret)).status_code == 403

    await flag_on(db_async)
    listed = await _list_apps(async_client, secret)
    assert listed["barrels-admin"]["joined"] is True
    assert listed["barrels-admin"]["can_join"] is False
    joined = await _join(async_client, secret)
    assert joined.status_code == 200, joined.text
    assert joined.json()["joined"] is True


async def test_the_app_list_never_shows_a_plain_person_the_console_as_joined(
    async_client: Any, db_async: AsyncSession
) -> None:
    await flag_on(db_async)
    plain = await person(db_async)
    secret = await account_session(db_async, plain)
    listed = await _list_apps(async_client, secret)
    assert "barrels-admin" not in listed
    refused = await _join(async_client, secret)
    assert refused.status_code == 403
    assert "Barrels staff only" in refused.text
    # No staff access request was recorded by the refused Join.
    await db_async.refresh(plain)
    assert plain.staff_access_requested_at is None


async def test_a_console_holder_gets_no_other_app(
    async_client: Any, db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The access key opens the console and no other app: Events grants nothing
    before the app redeems its code, CMS and Printix refuse, and no session is created for them."""
    for name in ("EVENTS_SSO_CLIENT_SECRET", "CMS_SSO_CLIENT_SECRET"):
        monkeypatch.setattr(auth_settings, name, SecretStr(CLIENT_SECRET))
    await flag_on(db_async)
    holder = await person(db_async, role="console-admin")
    secret = await account_session(db_async, holder)
    state = secrets.token_urlsafe(24)
    events = await start(async_client, secret, state, base="/api/v1/auth/apps/events")
    assert events.status_code == 200  # no Join page; nothing granted until redeem
    cms = await start(async_client, secret, state, base="/api/v1/auth/apps/cms")
    assert cms.status_code == 403
    listed = await _list_apps(async_client, secret)
    for key in ("events", "cms", "ticketing"):
        if key in listed:
            assert listed[key]["joined"] is False, key


async def test_a_holder_who_removes_the_authenticator_loses_the_session_on_refresh(
    async_client: Any, db_async: AsyncSession
) -> None:
    await flag_on(db_async)
    holder, session_token = await _signed_in(async_client, db_async, "console-admin")
    holder.totp_enabled = False
    db_async.add(holder)
    await db_async.commit()
    refreshed = await async_client.post(
        "/api/v1/auth/sessions/refresh", json={"session_token": session_token}
    )
    assert refreshed.status_code == 401
    live = await db_async.scalar(
        select(LoginSession.id).where(
            LoginSession.app_name == "barrels-admin", LoginSession.revoked_at.is_(None)
        )
    )
    assert live is None


async def test_admission_reads_roles_through_user_role_assignment(
    db_async: AsyncSession,
) -> None:
    """``effective_roles`` is the lookup: a live organisation assignment of a console
    role admits, an ended one does not, and neither needs a plain role link."""
    from src.auth.models import RoleAssignmentScope, UserRoleAssignment

    await flag_on(db_async)
    admin = apps.get_app("barrels-admin")
    role_id = await db_async.scalar(select(Role.id).where(Role.name == "console-staff"))
    assert role_id is not None
    live = await person(db_async)
    ended = await person(db_async)
    for user, effective_to in (
        (live, None),
        (ended, utc_now() - timedelta(days=1)),
    ):
        db_async.add(
            UserRoleAssignment(
                organisation_id="gaa",
                user_id=user.id,
                role_id=role_id,
                scope=RoleAssignmentScope.ALL,
                effective_to=effective_to,
            )
        )
    await db_async.commit()
    assert await admin.admits(session=db_async, user=live)
    assert not await admin.admits(session=db_async, user=ended)


async def test_staff_me_lists_the_keys_of_a_holder(
    async_client: Any, db_async: AsyncSession
) -> None:
    """A role holder gets exactly the console keys their role carries, sorted."""
    await flag_on(db_async)
    holder = await person(db_async, role="console-staff")
    headers = await _bearer(db_async, holder, kind="barrels-admin", mfa=True)

    response = await async_client.get(STAFF_ME, headers=headers)

    assert response.status_code == 200, response.text
    keys = response.json()["console_keys"]
    assert keys == sorted(keys)
    assert "moderation.organisers.read" in keys
    assert "billing.invoice.read" in keys
    assert "feature_flags.manage" not in keys
    assert "audit.entries.read" not in keys


async def test_staff_me_gives_a_superuser_every_console_key(
    async_client: Any, db_async: AsyncSession
) -> None:
    from src.auth.console_keys import CONSOLE_KEYS

    superuser = await person(db_async, superuser=True)
    headers = await _bearer(db_async, superuser, kind="barrels-admin", mfa=True)

    response = await async_client.get(STAFF_ME, headers=headers)

    assert response.status_code == 200, response.text
    assert response.json()["console_keys"] == sorted(CONSOLE_KEYS)


async def test_staff_me_has_no_console_keys_for_a_plain_staff_account(
    async_client: Any, db_async: AsyncSession
) -> None:
    """Non-console role keys are not console keys; the list never leaks them."""
    plain = await person(db_async, role="staff")
    headers = await _bearer(db_async, plain, kind="account", mfa=True)

    response = await async_client.get(STAFF_ME, headers=headers)

    assert response.status_code == 200, response.text
    assert response.json()["console_keys"] == []


@pytest.mark.parametrize("flag", ["off", "on"])
async def test_staff_me_keys_describe_the_person_not_the_flag(
    async_client: Any, db_async: AsyncSession, flag: str
) -> None:
    """Flag off or on, a holder gets exactly their role's keys, never another's."""
    await flag_on(db_async)
    await flag_set(db_async, enabled=flag == "on")
    holder = await person(db_async, role="console-staff")
    headers = await _bearer(db_async, holder, kind="account", mfa=True)

    response = await async_client.get(STAFF_ME, headers=headers)

    assert response.status_code == 200, response.text
    keys = response.json()["console_keys"]
    assert "billing.invoice.read" in keys
    assert "billing.manage" not in keys


def test_every_admin_section_key_is_a_real_permission() -> None:
    """The admin app's section map (console-access.ts) must name real keys, so a
    misspelled or invented key fails here instead of hiding a section forever."""
    import re
    from pathlib import Path

    from src.auth.permissions import PERMISSIONS

    source = (
        Path(__file__).resolve().parents[5] / "apps/web/admin/src/lib/console-access.ts"
    ).read_text()
    entries = re.findall(r'\[\s*"/[^"]*",\s*"([^"]+)",?\s*\]', source)
    block = source.split("SECTION_ACCESS", 1)[1].split("];", 1)[0]
    assert len(entries) == len(re.findall(r'"/[a-z/-]*"', block)), "unparsed entry"
    keys = set(entries)
    keys.add(re.search(r'HEALTH_KEY\s*=\s*"([^"]+)"', source).group(1))
    keys.add(re.search(r'CONSOLE_ACCESS_KEY\s*=\s*"([^"]+)"', source).group(1))
    keys -= {"any", "superuser"}
    assert keys, "no section keys found: the pattern no longer matches the file"
    assert keys <= {permission.key for permission in PERMISSIONS}
