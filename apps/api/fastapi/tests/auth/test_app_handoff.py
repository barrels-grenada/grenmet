"""Single sign-on handoff from the auth.barrels.gd account session (ADR-0017)."""

import secrets
from dataclasses import replace
from datetime import timedelta

import pytest
from pydantic import SecretStr
from sqlalchemy import select

from src.auth import app_service, apps, service
from src.auth.config import auth_settings
from src.auth.models import Session, User
from src.auth.modern_models import AuthChallenge
from src.auth.utils import decode_access_token, get_password_hash
from src.config import settings
from src.utils.datetime import utc_now
from tests.factories import make_department, make_employee

BASE = "/api/v1/auth/apps/events"
CLIENT_SECRET = "events-test-client-secret"


@pytest.fixture
async def seeded(monkeypatch, db_async):
    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db_async)
    monkeypatch.setattr(
        auth_settings, "EVENTS_SSO_CLIENT_SECRET", SecretStr(CLIENT_SECRET)
    )
    monkeypatch.setattr(
        auth_settings, "GAA_ADMIN_SSO_CLIENT_SECRET", SecretStr(CLIENT_SECRET)
    )
    monkeypatch.setattr(
        auth_settings, "BARRELS_ADMIN_SSO_CLIENT_SECRET", SecretStr(CLIENT_SECRET)
    )
    monkeypatch.setattr(
        auth_settings, "CAP_SSO_CLIENT_SECRET", SecretStr(CLIENT_SECRET)
    )
    monkeypatch.setattr(auth_settings, "HR_SSO_CLIENT_SECRET", SecretStr(CLIENT_SECRET))
    monkeypatch.setattr(app_service, "new_code", lambda: "123456")
    monkeypatch.setattr(app_service, "send_email", lambda **_: None)


async def _account_session(db_async, email="staffer@example.com") -> str:
    """A verified staff account signed in at auth.barrels.gd (legacy session)."""
    user = User(
        email=email,
        username=email.split("@", 1)[0],
        first_name="Staff",
        last_name="Member",
        hashed_password=get_password_hash("Staff-password-123!"),
        email_verified_at=utc_now(),
    )
    db_async.add(user)
    await db_async.commit()
    _, secret = await service.create_session(
        session=db_async, user=user, app_name="auth"
    )
    return secret


def _state() -> str:
    return secrets.token_urlsafe(24)


async def _start(async_client, secret, state, *, join=False, base=BASE):
    return await async_client.post(
        f"{base}/handoff",
        json={"session_token": secret, "state": state, "join": join},
    )


async def _redeem(async_client, code, state, *, base=BASE, secret=CLIENT_SECRET):
    return await async_client.post(
        f"{base}/handoff/redeem",
        json={"code": code, "state": state, "client_secret": secret},
    )


@pytest.mark.asyncio
async def test_join_once_then_handoff_creates_an_app_session(
    async_client, db_async, seeded
):
    _ = seeded
    secret = await _account_session(db_async)
    state = _state()

    joined = await _start(async_client, secret, state, join=True)
    assert joined.status_code == 200, joined.text
    body = joined.json()
    assert body["callback_url"].endswith("/auth/callback")

    redeemed = await _redeem(async_client, body["code"], state)
    assert redeemed.status_code == 200, redeemed.text
    session_body = redeemed.json()
    assert session_body["session"]["app_name"] == "events"
    assert session_body["session_token"] != secret
    claims = decode_access_token(session_body["access_token"])
    assert claims["app"] == "events"

    # Already a member: later handoffs need no join.
    again = await _start(async_client, secret, _state())
    assert again.status_code == 200


@pytest.mark.asyncio
async def test_codes_are_single_use_and_bound_to_state(async_client, db_async, seeded):
    _ = seeded
    secret = await _account_session(db_async)
    state = _state()
    code = (await _start(async_client, secret, state, join=True)).json()["code"]
    assert (await _redeem(async_client, code, state)).status_code == 200
    assert (await _redeem(async_client, code, state)).status_code == 400

    # A wrong state spends the code, so the right state can't retry it.
    code = (await _start(async_client, secret, state)).json()["code"]
    assert (await _redeem(async_client, code, _state())).status_code == 400
    assert (await _redeem(async_client, code, state)).status_code == 400


@pytest.mark.asyncio
async def test_only_the_app_server_can_redeem(async_client, db_async, seeded):
    _ = seeded
    secret = await _account_session(db_async)
    state = _state()
    code = (await _start(async_client, secret, state, join=True)).json()["code"]
    wrong = await _redeem(async_client, code, state, secret="guessed-secret")
    assert wrong.status_code == 401
    # A rejected secret doesn't spend the code for the real app.
    assert (await _redeem(async_client, code, state)).status_code == 200


@pytest.mark.asyncio
async def test_expired_codes_are_refused(async_client, db_async, seeded):
    _ = seeded
    secret = await _account_session(db_async)
    state = _state()
    code = (await _start(async_client, secret, state, join=True)).json()["code"]
    challenge = (
        await db_async.execute(
            select(AuthChallenge).where(
                AuthChallenge.purpose == app_service.HANDOFF_PURPOSE
            )
        )
    ).scalar_one()
    challenge.expires_at = utc_now() - timedelta(seconds=1)
    db_async.add(challenge)
    await db_async.commit()
    assert (await _redeem(async_client, code, state)).status_code == 400


@pytest.mark.asyncio
async def test_codes_only_work_in_the_app_they_were_issued_for(
    async_client, db_async, seeded, monkeypatch
):
    _ = seeded
    events = apps.get_app("events")
    other = replace(events, key="other", label="Other")
    monkeypatch.setattr(apps, "_apps", lambda: {"events": events, "other": other})
    secret = await _account_session(db_async)
    state = _state()
    code = (await _start(async_client, secret, state, join=True)).json()["code"]
    wrong = await _redeem(async_client, code, state, base="/api/v1/auth/apps/other")
    assert wrong.status_code == 400


@pytest.mark.asyncio
async def test_only_a_live_account_session_can_start_a_handoff(
    async_client, db_async, seeded
):
    _ = seeded
    # An app session (Events) must never mint access to another app.
    await async_client.post(f"{BASE}/email-code/start", json={"email": "r@example.com"})
    app_secret = (
        await async_client.post(
            f"{BASE}/email-code/verify",
            json={"email": "r@example.com", "code": "123456"},
        )
    ).json()["session_token"]
    assert (await _start(async_client, app_secret, _state())).status_code == 401

    assert (await _start(async_client, "not-a-session", _state())).status_code == 401

    secret = await _account_session(db_async)
    await async_client.post(
        "/api/v1/auth/sessions/logout", json={"session_token": secret}
    )
    assert (await _start(async_client, secret, _state(), join=True)).status_code == 401


@pytest.mark.asyncio
async def test_closed_apps_require_an_admin_grant(
    async_client, db_async, seeded, monkeypatch
):
    _ = seeded
    monkeypatch.setattr(auth_settings, "ALLOW_PUBLIC_SIGNUP", False)
    secret = await _account_session(db_async)
    response = await _start(async_client, secret, _state(), join=True)
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_apps_without_sso_refuse_handoff(
    async_client, db_async, seeded, monkeypatch
):
    _ = seeded
    events = replace(apps.get_app("events"), client_secret="")
    monkeypatch.setattr(apps, "_apps", lambda: {"events": events})
    secret = await _account_session(db_async)
    assert (await _start(async_client, secret, _state(), join=True)).status_code == 404
    assert (await _redeem(async_client, "x" * 32, _state())).status_code == 404


@pytest.mark.asyncio
async def test_staff_cookie_routes_refuse_app_sessions(async_client, db_async, seeded):
    _ = seeded
    cookie = auth_settings.BROWSER_SESSION_COOKIE_NAME
    staff_secret = await _account_session(db_async)
    state = _state()
    code = (await _start(async_client, staff_secret, state, join=True)).json()["code"]
    app_secret = (await _redeem(async_client, code, state)).json()["session_token"]

    async_client.cookies.set(cookie, staff_secret)
    staff = await async_client.get("/api/v1/auth/browser/session")
    assert staff.status_code == 200, staff.text
    async_client.cookies.set(cookie, app_secret)
    scoped = await async_client.get("/api/v1/auth/browser/session")
    assert scoped.status_code == 401


ADMIN = "/api/v1/auth/apps/gaa-admin"


@pytest.mark.asyncio
async def test_staff_apps_get_staff_tokens_and_cookie_access(
    async_client, db_async, seeded
):
    _ = seeded
    secret = await _account_session(db_async)
    state = _state()
    started = await _start(async_client, secret, state, base=ADMIN)
    assert started.status_code == 200, started.text  # no join step for staff
    redeemed = await _redeem(async_client, started.json()["code"], state, base=ADMIN)
    assert redeemed.status_code == 200, redeemed.text
    body = redeemed.json()
    assert body["session"]["app_name"] == "gaa-admin"
    claims = decode_access_token(body["access_token"])
    assert "app" not in claims
    me = await async_client.get(
        "/api/v1/auth/users/me",
        headers={"Authorization": f"Bearer {body['access_token']}"},
    )
    assert me.status_code == 200

    # Exchange and refresh keep it an ordinary staff session.
    exchanged = await async_client.post(
        "/api/v1/auth/sessions/access-token",
        json={"session_token": body["session_token"]},
    )
    assert "app" not in decode_access_token(exchanged.json()["access_token"])
    async_client.cookies.set(
        auth_settings.BROWSER_SESSION_COOKIE_NAME, body["session_token"]
    )
    assert (await async_client.get("/api/v1/auth/browser/session")).status_code == 200

    # A staff-app session is not the account session: it can't hand off.
    onward = await _start(async_client, body["session_token"], _state())
    assert onward.status_code == 401


@pytest.mark.asyncio
async def test_staff_apps_refuse_unapproved_accounts(async_client, db_async, seeded):
    _ = seeded
    secret = await _account_session(db_async, email="applicant@example.com")
    user = await service.get_user_by_email(
        session=db_async, email="applicant@example.com"
    )
    assert user is not None
    user.registration_pending = True
    db_async.add(user)
    await db_async.commit()
    response = await _start(async_client, secret, _state(), join=True, base=ADMIN)
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_legacy_login_cannot_claim_a_staff_app_session(async_client, db_async):
    user = User(
        email="staffer2@example.com",
        username="staffer2",
        first_name="Staff",
        last_name="Member",
        hashed_password=get_password_hash("Staff-password-123!"),
    )
    db_async.add(user)
    await db_async.commit()
    response = await async_client.post(
        "/api/v1/auth/sessions",
        json={
            "email": "staffer2@example.com",
            "password": "Staff-password-123!",
            "app_name": "gaa-admin",
        },
    )
    assert response.status_code == 200
    assert response.json()["session"]["app_name"] is None


CONTROL = "/api/v1/auth/apps/barrels-admin"


@pytest.mark.asyncio
async def test_barrels_admin_refuses_approved_staff_who_are_not_superusers(
    async_client, db_async, seeded
):
    _ = seeded
    secret = await _account_session(db_async)
    started = await _start(async_client, secret, _state(), join=True, base=CONTROL)
    assert started.status_code == 403
    assert "Barrels staff only" in started.text

    # Not admitted: the console is left off the account app list (7 Dec 2026).
    listed = await _list_apps(async_client, secret)
    assert "barrels-admin" not in listed
    joined = await async_client.post(
        "/api/v1/auth/account/apps/barrels-admin/join",
        json={"session_token": secret},
    )
    assert joined.status_code == 403


@pytest.mark.asyncio
async def test_barrels_admin_signs_in_superusers_with_staff_tokens(
    async_client, db_async, seeded
):
    _ = seeded
    secret = await _account_session(db_async, email="owner@example.com")
    user = await service.get_user_by_email(session=db_async, email="owner@example.com")
    assert user is not None
    user.is_superuser = True
    db_async.add(user)
    await db_async.commit()

    state = _state()
    started = await _start(async_client, secret, state, base=CONTROL)
    assert started.status_code == 200, started.text
    redeemed = await _redeem(async_client, started.json()["code"], state, base=CONTROL)
    assert redeemed.status_code == 200, redeemed.text
    body = redeemed.json()
    assert body["session"]["app_name"] == "barrels-admin"
    claims = decode_access_token(body["access_token"])
    assert "app" not in claims

    # Demoting the account ends the session on its next exchange.
    user.is_superuser = False
    db_async.add(user)
    await db_async.commit()
    exchanged = await async_client.post(
        "/api/v1/auth/sessions/access-token",
        json={"session_token": body["session_token"]},
    )
    assert exchanged.status_code == 401


async def _list_apps(async_client, secret) -> dict:
    response = await async_client.post(
        "/api/v1/auth/account/apps", json={"session_token": secret}
    )
    assert response.status_code == 200, response.text
    return {row["key"]: row for row in response.json()}


CAP_DESK = "/api/v1/auth/apps/cap"


@pytest.mark.asyncio
async def test_cap_desk_signs_in_approved_staff_with_staff_tokens(
    async_client, db_async, seeded
):
    """The CAP desk is a staff app: no join step, ordinary staff tokens (no app claim)."""
    _ = seeded
    secret = await _account_session(db_async, email="forecaster@example.com")
    state = _state()
    started = await _start(async_client, secret, state, base=CAP_DESK)
    assert started.status_code == 200, started.text
    redeemed = await _redeem(async_client, started.json()["code"], state, base=CAP_DESK)
    assert redeemed.status_code == 200, redeemed.text
    body = redeemed.json()
    assert body["session"]["app_name"] == "cap"
    claims = decode_access_token(body["access_token"])
    assert "app" not in claims
    assert apps.get_app("cap").callback_url.endswith("/auth/callback")


@pytest.mark.asyncio
async def test_cap_desk_refuses_unapproved_accounts(async_client, db_async, seeded):
    _ = seeded
    secret = await _account_session(db_async, email="applicant2@example.com")
    user = await service.get_user_by_email(
        session=db_async, email="applicant2@example.com"
    )
    assert user is not None
    user.registration_pending = True
    db_async.add(user)
    await db_async.commit()
    response = await _start(async_client, secret, _state(), join=True, base=CAP_DESK)
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_cap_desk_redeem_needs_its_own_secret(async_client, db_async, seeded):
    _ = seeded
    secret = await _account_session(db_async, email="forecaster2@example.com")
    state = _state()
    started = await _start(async_client, secret, state, base=CAP_DESK)
    assert started.status_code == 200, started.text
    wrong = await _redeem(
        async_client,
        started.json()["code"],
        state,
        base=CAP_DESK,
        secret="not-the-cap-desk-secret",
    )
    assert wrong.status_code in {401, 403}, wrong.text


HR = "/api/v1/auth/apps/hr"


@pytest.mark.asyncio
async def test_hr_handoff_and_redeem_return_503_without_a_secret(
    async_client, db_async, seeded, monkeypatch
):
    _ = seeded
    monkeypatch.setattr(auth_settings, "HR_SSO_CLIENT_SECRET", SecretStr(""))
    secret = await _account_session(db_async)
    started = await _start(async_client, secret, _state(), base=HR)
    assert started.status_code == 503
    redeemed = await _redeem(async_client, "x" * 32, _state(), base=HR)
    assert redeemed.status_code == 503


@pytest.mark.asyncio
async def test_hr_signs_in_approved_gaa_staff_with_staff_tokens(
    async_client, db_async, seeded, monkeypatch
):
    _ = seeded
    monkeypatch.setattr(auth_settings, "HR_APP_URL", "https://hr.example.com/")
    email = "hr-staff@example.com"
    secret = await _account_session(db_async, email=email)
    user = await service.get_user_by_email(session=db_async, email=email)
    assert user is not None
    department = await make_department(
        db_async, "hr-handoff-test", organisation_id="gaa"
    )
    await make_employee(db_async, user=user, department_id=department.id)

    state = _state()
    started = await _start(async_client, secret, state, base=HR)
    assert started.status_code == 200, started.text
    assert started.json()["callback_url"] == "https://hr.example.com/auth/callback"

    redeemed = await _redeem(async_client, started.json()["code"], state, base=HR)
    assert redeemed.status_code == 200, redeemed.text
    body = redeemed.json()
    assert body["session"]["app_name"] == "hr"
    claims = decode_access_token(body["access_token"])
    assert "app" not in claims
    response = await async_client.get(
        "/api/v1/hr/me/organisations",
        headers={"Authorization": f"Bearer {body['access_token']}"},
    )
    assert response.status_code == 200, response.text
    assert [(org["id"], org["scope"]) for org in response.json()] == [("gaa", "SELF")]


async def _age_sign_in(db_async, secret: str, *, minutes: int) -> None:
    """Make the account session's credential check ``minutes`` old (its auth_time)."""
    row = await service.get_session_by_secret(session=db_async, session_secret=secret)
    row.signed_in_at = utc_now() - timedelta(minutes=minutes)
    db_async.add(row)
    await db_async.commit()


@pytest.mark.asyncio
async def test_a_staff_tool_refuses_a_handoff_from_an_old_sign_in(
    async_client, db_async, seeded
):
    """ADR-0086 decision f: staff tools check auth_time, not just a live session."""
    _ = seeded
    secret = await _account_session(db_async)
    await _age_sign_in(db_async, secret, minutes=11)

    started = await _start(async_client, secret, _state(), base=ADMIN)

    assert started.status_code == 403, started.text
    assert started.json()["code"] == "fresh_login_required"


@pytest.mark.asyncio
async def test_a_staff_tool_accepts_a_recent_sign_in(async_client, db_async, seeded):
    _ = seeded
    secret = await _account_session(db_async)
    await _age_sign_in(db_async, secret, minutes=9)

    started = await _start(async_client, secret, _state(), base=ADMIN)

    assert started.status_code == 200, started.text


@pytest.mark.asyncio
async def test_a_staff_tool_rechecks_auth_time_when_the_code_is_redeemed(
    async_client, db_async, seeded
):
    """The check is the app's own: a code minted on a fresh sign-in is refused if the
    sign-in was already too old when it is redeemed (beyond the one-minute code)."""
    _ = seeded
    secret = await _account_session(db_async)
    await _age_sign_in(db_async, secret, minutes=9)
    state = _state()
    code = (await _start(async_client, secret, state, base=ADMIN)).json()["code"]
    await _age_sign_in(db_async, secret, minutes=12)

    redeemed = await _redeem(async_client, code, state, base=ADMIN)

    assert redeemed.status_code == 403, redeemed.text
    assert redeemed.json()["code"] == "fresh_login_required"


@pytest.mark.asyncio
async def test_everyday_apps_do_not_ask_for_a_fresh_sign_in(
    async_client, db_async, seeded
):
    _ = seeded
    secret = await _account_session(db_async)
    await _age_sign_in(db_async, secret, minutes=60 * 24 * 5)

    started = await _start(async_client, secret, _state(), join=True)

    assert started.status_code == 200, started.text


def test_the_scanner_and_every_staff_app_carry_the_step_up_window():
    assert apps.get_app("ticketing").fresh_login_seconds == apps.FRESH_LOGIN_SECONDS
    for app in apps.registered_apps():
        if app.scope == "staff":
            assert app.fresh_login_seconds == apps.FRESH_LOGIN_SECONDS, app.key
    for key in ("events", "salesbus", "janitor", "shopkeeper"):
        assert apps.get_app(key).fresh_login_seconds is None, key


# --- The address on the session record of an app that runs on Workers ----------

WEB_SECRET = "w" * 40


async def _recorded_address(async_client, db_async, monkeypatch, headers) -> str | None:
    """Redeem a code as the HR web server would and read the session it made."""
    monkeypatch.setattr(settings, "TRUSTED_WEB_SECRET", WEB_SECRET)
    state = _state()
    started = await _start(
        async_client, await _account_session(db_async), state, base=HR
    )
    assert started.status_code == 200, started.text
    redeemed = await async_client.post(
        f"{HR}/handoff/redeem",
        json={
            "code": started.json()["code"],
            "state": state,
            "client_secret": CLIENT_SECRET,
        },
        headers=headers,
    )
    assert redeemed.status_code == 200, redeemed.text
    return (
        await db_async.execute(
            select(Session.ip_address).where(Session.app_name == "hr")
        )
    ).scalar_one()


@pytest.mark.asyncio
@pytest.mark.parametrize("visitor", ["203.0.113.7", "2001:db8::7"])
async def test_redeem_records_the_visitor_the_web_server_names(
    async_client, db_async, seeded, monkeypatch, visitor
):
    _ = seeded
    headers = {"X-Visitor-IP": visitor, "X-Visitor-Secret": WEB_SECRET}
    recorded = await _recorded_address(async_client, db_async, monkeypatch, headers)
    assert recorded == visitor


@pytest.mark.asyncio
async def test_a_token_exchange_keeps_the_visitor(
    async_client, db_async, seeded, monkeypatch
):
    """Every page of a web app exchanges the session, which writes the address again."""
    _ = seeded
    monkeypatch.setattr(settings, "TRUSTED_WEB_SECRET", WEB_SECRET)
    secret = await _account_session(db_async)
    visitor = {"X-Visitor-IP": "203.0.113.7", "X-Visitor-Secret": WEB_SECRET}
    for headers, expected in ((visitor, "203.0.113.7"), ({}, "127.0.0.1")):
        exchanged = await async_client.post(
            "/api/v1/auth/sessions/access-token",
            json={"session_token": secret},
            headers=headers,
        )
        assert exchanged.status_code == 200, exchanged.text
        recorded = await db_async.execute(
            select(Session.ip_address).execution_options(populate_existing=True)
        )
        assert recorded.scalar_one() == expected


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "headers",
    [
        {"X-Visitor-IP": "203.0.113.7"},
        {"X-Visitor-IP": "203.0.113.7", "X-Visitor-Secret": "x" * 40},
        {"X-Visitor-IP": "not-an-address", "X-Visitor-Secret": WEB_SECRET},
    ],
)
async def test_redeem_records_the_connection_without_a_valid_pair(
    async_client, db_async, seeded, monkeypatch, headers
):
    _ = seeded
    recorded = await _recorded_address(async_client, db_async, monkeypatch, headers)
    assert recorded == "127.0.0.1"
