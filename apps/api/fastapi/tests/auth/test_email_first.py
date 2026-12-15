"""Email-first sign-up and the limited account (#3976).

Entering an email creates an unverified account and signs the person in. Until the
email is verified the account is limited: it reaches the Account home and nothing
else. Newsletter opt-in is double opt-in through ``subscriptions``.
"""

from datetime import timedelta

import pytest
from fakeredis import FakeAsyncRedis
from pydantic import SecretStr
from sqlalchemy import func, select

from src.auth import app_service, email_first
from src.auth.config import auth_settings
from src.auth.lockout import LoginLockout
from src.auth.models import Session as LoginSession
from src.auth.models import TermsAcceptance, User
from src.exceptions import AppException
from src.outbox import Outbox
from src.subscriptions import service as subscriptions
from src.subscriptions.constants import CONFIRM_PURPOSE
from src.subscriptions.models import ListSubscription, SubscriptionStatus
from src.utils.datetime import utc_now
from tests.auth.agreed import AGREED
from tests.factories import make_user

pytestmark = pytest.mark.usefixtures("db_async")

BASE = "/api/v1/auth"
EMAIL = "first.timer@example.com"
CODE = "123456"
GENERIC = email_first.GENERIC_REPLY


@pytest.fixture(autouse=True)
async def _on(monkeypatch, db_async):
    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db_async)
    monkeypatch.setattr(auth_settings, "EMAIL_FIRST_SIGNUP_ENABLED", True)
    monkeypatch.setattr(app_service, "new_code", lambda: CODE)
    monkeypatch.setattr(app_service, "send_email", lambda **_: None)


ACCOUNT_SECRET = "account-test-secret-0001-padding"


async def _account_session(async_client, monkeypatch, login: dict) -> dict:
    """The account app's own session, as the Account home signs in."""
    monkeypatch.setattr(
        auth_settings, "ACCOUNT_SSO_CLIENT_SECRET", SecretStr(ACCOUNT_SECRET)
    )
    opened = await async_client.post(
        f"{BASE}/apps/account/handoff",
        json={"session_token": login["session_token"], "state": "s" * 20},
    )
    assert opened.status_code == 200, opened.text
    redeemed = await async_client.post(
        f"{BASE}/apps/account/handoff/redeem",
        json={
            "code": opened.json()["code"],
            "state": "s" * 20,
            "client_secret": ACCOUNT_SECRET,
        },
    )
    assert redeemed.status_code == 200, redeemed.text
    return redeemed.json()


async def _account_home(async_client, monkeypatch, login: dict) -> dict[str, str]:
    """The headers of the account app's own session: how the Account home calls."""
    return _bearer(await _account_session(async_client, monkeypatch, login))


def _bearer(login: dict) -> dict[str, str]:
    return {"Authorization": f"Bearer {login['access_token']}"}


async def _start(async_client, email=EMAIL, **extra):
    return await async_client.post(
        f"{BASE}/email-first/start", json={"email": email, **AGREED, **extra}
    )


async def _user(db_async, email=EMAIL) -> User | None:
    db_async.expire_all()
    return await db_async.scalar(select(User).where(User.email == email))


async def _signed_in(async_client) -> dict:
    response = await _start(async_client)
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "signed_in"
    return response.json()["login"]


async def test_switched_off_the_route_does_not_exist(
    async_client, db_async, monkeypatch
):
    monkeypatch.setattr(auth_settings, "EMAIL_FIRST_SIGNUP_ENABLED", False)
    assert (await _start(async_client)).status_code == 404
    assert await _user(db_async) is None


async def test_a_new_address_gets_a_limited_account_and_a_session(
    async_client, db_async
):
    response = await _start(async_client)
    body = response.json()
    assert body["status"] == "signed_in"
    assert body["login"]["session_token"]
    user = await _user(db_async)
    assert user is not None
    assert user.email_first_at is not None
    assert user.email_verified_at is None
    assert user.email_limited is True
    assert user.is_active
    # The button is the agreement (#3419), recorded with the account.
    rows = (
        await db_async.scalars(
            select(TermsAcceptance).where(TermsAcceptance.user_id == user.id)
        )
    ).all()
    assert len(rows) == 1
    # No mailbox proof backs the session.
    session = await db_async.scalar(
        select(LoginSession).where(LoginSession.user_id == user.id)
    )
    assert session is not None
    assert session.email_code_verified_at is None
    # No newsletter row unless it was asked for.
    assert await db_async.scalar(select(func.count(ListSubscription.id))) == 0


async def test_without_agreement_nothing_is_created_for_any_address(
    async_client, db_async
):
    await make_user(db_async, email="known.person@example.com")
    for email in (EMAIL, "known.person@example.com"):
        response = await async_client.post(
            f"{BASE}/email-first/start", json={"email": email}
        )
        assert response.status_code == 400
    assert await _user(db_async) is None


async def test_a_known_address_is_never_signed_in_it_gets_the_normal_code(
    async_client, db_async
):
    await make_user(db_async, email="known.person@example.com")
    response = await _start(async_client, "known.person@example.com")
    assert response.status_code == 200
    assert response.json() == {
        "status": "code_sent",
        "message": GENERIC,
        "login": None,
    }
    # The code it sent is the ordinary sign-in code: it signs in the way it always did.
    verified = await async_client.post(
        f"{BASE}/email-code/verify",
        json={"email": "known.person@example.com", "code": CODE},
    )
    assert verified.status_code == 200
    count = await db_async.scalar(
        select(func.count(User.id)).where(User.email == "known.person@example.com")
    )
    assert count == 1


async def test_a_refused_address_looks_like_a_known_one(
    async_client, db_async, monkeypatch
):
    async def refuse(*_args, **_kwargs):
        raise AppException("This address cannot be used", 409)

    monkeypatch.setattr(app_service, "_create_member", refuse)
    response = await _start(async_client)
    assert response.json()["status"] == "code_sent"
    assert response.json()["message"] == GENERIC
    assert await _user(db_async) is None


async def test_each_client_can_start_only_so_often_an_hour(
    async_client, db_async, monkeypatch
):
    limit = LoginLockout(
        redis_url=None,
        max_attempts=2,
        lockout_seconds=3600,
        window_seconds=3600,
        client=FakeAsyncRedis(decode_responses=True),
        prefix="emailfirsttest",
    )
    monkeypatch.setattr(email_first, "email_first_ip_limit", limit)
    monkeypatch.setattr(app_service, "_code_request_allowed", lambda *_a, **_k: _true())
    for n in range(2):
        assert (await _start(async_client, f"burst{n}@example.com")).json()[
            "status"
        ] == "signed_in"
    over = await _start(async_client, "burst9@example.com")
    assert over.json()["status"] == "code_sent"
    assert await _user(db_async, "burst9@example.com") is None


async def _true() -> bool:
    return True


# --- The limited account: exactly what it may and may not do ----------------------


async def test_a_limited_account_reaches_the_account_home_only(
    async_client, monkeypatch
):
    login = await _signed_in(async_client)
    me = await async_client.get(f"{BASE}/users/me", headers=_bearer(login))
    assert me.status_code == 200
    assert me.json()["email_limited"] is True
    assert me.json()["email_verified_at"] is None
    headers = await _account_home(async_client, monkeypatch, login)
    for path in (
        "/users/me",
        "/users/me/profile",
        "/users/me/terms",
        "/users/me/newsletter",
    ):
        assert (
            await async_client.get(f"{BASE}{path}", headers=headers)
        ).status_code == 200, path


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("patch", "/users/me/profile", {"first_name": "Someone"}),
        ("patch", "/users/me", {"first_name": "Someone"}),
        ("put", "/users/me/username", {"username": "someone_new"}),
        ("get", "/users/me/security", None),
        ("get", "/users/me/username", None),
        ("post", "/users/me/staff-access-request", None),
        ("delete", "/users/me", None),
    ],
)
async def test_every_other_account_route_is_closed_until_verified(
    async_client, monkeypatch, method, path, body
):
    login = await _signed_in(async_client)
    home = await _account_home(async_client, monkeypatch, login)
    for headers in (_bearer(login), home):
        response = await async_client.request(
            method.upper(), f"{BASE}{path}", headers=headers, json=body
        )
        assert response.status_code == 403, (path, response.text)
        assert response.json()["detail"].startswith("email_verification_required")


async def test_a_limited_account_cannot_open_another_app(async_client, monkeypatch):
    monkeypatch.setattr(
        auth_settings,
        "EVENTS_SSO_CLIENT_SECRET",
        SecretStr("events-test-secret-0001-padding"),
    )
    login = await _signed_in(async_client)
    refused = await async_client.post(
        f"{BASE}/apps/events/handoff",
        json={"session_token": login["session_token"], "state": "s" * 20, "join": True},
    )
    assert refused.status_code == 403
    assert refused.json()["detail"].startswith("email_verification_required")


async def test_a_limited_account_may_open_the_account_app(async_client, monkeypatch):
    login = await _signed_in(async_client)
    headers = await _account_home(async_client, monkeypatch, login)
    assert (
        await async_client.get(f"{BASE}/users/me", headers=headers)
    ).status_code == 200


async def test_an_older_unverified_account_is_not_limited(db_async):
    user = await make_user(db_async, email="old.unverified@example.com")
    user.email_verified_at = None
    db_async.add(user)
    await db_async.commit()
    assert user.email_first_at is None
    assert user.email_limited is False


# --- Verifying lifts the limit ---------------------------------------------------


async def test_the_emailed_code_verifies_and_lifts_the_limit(async_client, db_async):
    headers = _bearer(await _signed_in(async_client))
    resend = await async_client.post(
        f"{BASE}/users/me/email-verification/code", headers=headers
    )
    assert resend.status_code == 200
    wrong = await async_client.post(
        f"{BASE}/users/me/email-verification/confirm",
        headers=headers,
        json={"code": "000000"},
    )
    assert wrong.status_code == 400
    confirmed = await async_client.post(
        f"{BASE}/users/me/email-verification/confirm",
        headers=headers,
        json={"code": CODE},
    )
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["email_limited"] is False
    assert confirmed.json()["email_verified_at"] is not None
    user = await _user(db_async)
    assert user is not None
    assert user.email_limited is False
    open_now = await async_client.get(f"{BASE}/users/me/security", headers=headers)
    assert open_now.status_code == 200


async def test_five_wrong_codes_lock_the_code(async_client):
    headers = _bearer(await _signed_in(async_client))
    for _ in range(app_service.MAX_CODE_ATTEMPTS):
        await async_client.post(
            f"{BASE}/users/me/email-verification/confirm",
            headers=headers,
            json={"code": "111111"},
        )
    late = await async_client.post(
        f"{BASE}/users/me/email-verification/confirm",
        headers=headers,
        json={"code": CODE},
    )
    assert late.status_code == 400


async def test_the_owner_signing_in_by_code_ends_a_squatters_session(
    async_client, db_async
):
    squatter = _bearer(await _signed_in(async_client))
    assert (
        await async_client.get(f"{BASE}/users/me", headers=squatter)
    ).status_code == 200
    # The real owner enters the address: a code, then the ordinary verified sign-in.
    again = await _start(async_client)
    assert again.json()["status"] == "code_sent"
    owner = await async_client.post(
        f"{BASE}/email-code/verify", json={"email": EMAIL, "code": CODE}
    )
    assert owner.status_code == 200
    assert (
        await async_client.get(f"{BASE}/users/me", headers=squatter)
    ).status_code == 401
    user = await _user(db_async)
    assert user is not None
    assert user.email_verified_at is not None


# --- Newsletter: double opt-in, own address only ---------------------------------


async def _row(db_async) -> ListSubscription | None:
    db_async.expire_all()
    return await db_async.scalar(select(ListSubscription))


async def test_the_unticked_choice_subscribes_nobody(async_client, db_async):
    headers = _bearer(await _signed_in(async_client))
    status = await async_client.get(f"{BASE}/users/me/newsletter", headers=headers)
    assert status.json()["status"] == "none"
    assert await _row(db_async) is None


async def test_opting_in_at_sign_up_is_pending_until_the_mailbox_confirms(
    async_client, db_async
):
    login = (await _start(async_client, newsletter_opt_in=True)).json()["login"]
    row = await _row(db_async)
    assert row is not None
    assert row.status == SubscriptionStatus.PENDING.value
    assert row.list_key == "barrels"
    status = await async_client.get(
        f"{BASE}/users/me/newsletter", headers=_bearer(login)
    )
    assert status.json()["status"] == "pending"
    # Only the confirmation link, sent to the mailbox, makes it confirmed.
    token = subscriptions._make_token(
        subscription_id=row.id, purpose=CONFIRM_PURPOSE, ttl=timedelta(days=1)
    )
    await subscriptions.confirm(session=db_async, token=token)
    status = await async_client.get(
        f"{BASE}/users/me/newsletter", headers=_bearer(login)
    )
    assert status.json()["status"] == "confirmed"


async def test_choosing_and_unchoosing_once_verified(async_client, db_async):
    headers = _bearer(await _signed_in(async_client))
    await async_client.post(
        f"{BASE}/users/me/email-verification/confirm",
        headers=headers,
        json={"code": CODE},
    )
    on = await async_client.put(
        f"{BASE}/users/me/newsletter", headers=headers, json={"opt_in": True}
    )
    assert on.json()["status"] == "pending"
    row = await _row(db_async)
    assert row is not None
    token = subscriptions._make_token(
        subscription_id=row.id, purpose=CONFIRM_PURPOSE, ttl=timedelta(days=1)
    )
    await subscriptions.confirm(session=db_async, token=token)
    off = await async_client.put(
        f"{BASE}/users/me/newsletter", headers=headers, json={"opt_in": False}
    )
    assert off.json()["status"] == "none"


async def test_entering_someone_elses_email_does_not_subscribe_them(
    async_client, db_async
):
    # The stranger ticks the box for a victim's address: a pending row only, which
    # is never mailed (only confirmed rows are) and is purged when it expires.
    await _start(async_client, "victim@example.com", newsletter_opt_in=True)
    row = await _row(db_async)
    assert row is not None
    assert row.status != SubscriptionStatus.CONFIRMED.value
    assert row.confirmed_at is None


# --- Expiry ----------------------------------------------------------------------


async def _age(db_async, email, days):
    user = await _user(db_async, email)
    assert user is not None
    user.email_first_at = utc_now() - timedelta(days=days)
    db_async.add(user)
    await db_async.commit()


async def test_an_account_never_verified_expires_and_a_verified_one_does_not(
    async_client, db_async
):
    await _start(async_client, "stale@example.com", newsletter_opt_in=True)
    await _start(async_client, "kept@example.com")
    headers = _bearer(
        (await _start(async_client, "verified@example.com")).json()["login"]
    )
    await async_client.post(
        f"{BASE}/users/me/email-verification/confirm",
        headers=headers,
        json={"code": CODE},
    )
    for email in ("stale@example.com", "verified@example.com"):
        await _age(db_async, email, 31)
    await _age(db_async, "kept@example.com", 29)

    assert await email_first.expire_unverified(db_async) == 1

    stale = await db_async.scalar(
        select(User).where(User.email_first_at.is_(None), User.is_active.is_(False))
    )
    assert stale is not None  # anonymised: the row stays, the address is gone
    assert await _user(db_async, "stale@example.com") is None
    kept = await _user(db_async, "kept@example.com")
    assert kept is not None
    assert kept.is_active
    verified = await _user(db_async, "verified@example.com")
    assert verified is not None
    assert verified.is_active
    # Its pending newsletter row went with it; nothing was ever confirmed.
    assert await _row(db_async) is None
    # A second run finds nothing to do.
    assert await email_first.expire_unverified(db_async) == 0


async def test_a_confirmed_newsletter_row_survives_the_expiry(async_client, db_async):
    await _start(async_client, "optin@example.com", newsletter_opt_in=True)
    row = await _row(db_async)
    assert row is not None
    token = subscriptions._make_token(
        subscription_id=row.id, purpose=CONFIRM_PURPOSE, ttl=timedelta(days=1)
    )
    await subscriptions.confirm(session=db_async, token=token)
    await _age(db_async, "optin@example.com", 40)
    assert await email_first.expire_unverified(db_async) == 1
    kept = await _row(db_async)
    assert kept is not None
    assert kept.status == SubscriptionStatus.CONFIRMED.value
    assert kept.email == "optin@example.com"


async def test_expiry_sends_no_deleted_notice_to_the_unproven_address(
    async_client, db_async
):
    await _start(async_client, "quiet@example.com")
    await _age(db_async, "quiet@example.com", 40)
    await email_first.expire_unverified(db_async)
    queued = (await db_async.scalars(select(Outbox))).all()
    assert not [row for row in queued if row.dedupe_key.startswith("account-deleted")]


def test_no_route_lets_a_caller_switch_the_limit_off():
    # ``limited_ok`` is a dependency's keyword, never something a request may send.
    from src.main import app

    schema = app.openapi()
    names = {
        parameter["name"]
        for path in schema["paths"].values()
        for operation in path.values()
        if isinstance(operation, dict)
        for parameter in operation.get("parameters", [])
    }
    assert "limited_ok" not in names


async def test_the_account_app_can_exchange_its_session_while_limited(
    async_client, monkeypatch
):
    """The Account home reads on the server with a token from this exchange."""
    login = await _signed_in(async_client)
    app_session = await _account_session(async_client, monkeypatch, login)
    exchanged = await async_client.post(
        f"{BASE}/sessions/access-token",
        json={"session_token": app_session["session_token"]},
    )
    assert exchanged.status_code == 200, exchanged.text
    me = await async_client.get(
        f"{BASE}/users/me",
        headers={"Authorization": f"Bearer {exchanged.json()['access_token']}"},
    )
    assert me.json()["email_limited"] is True


# --- Security review fixes -------------------------------------------------------


async def test_staff_approval_while_limited_does_not_survive_the_owners_first_code(
    async_client, db_async
):
    squatter = _bearer(await _signed_in(async_client))
    user = await _user(db_async)
    assert user is not None
    # An administrator approves the registration (baseline) while it is limited.
    user.registration_pending = False
    user.staff_access_requested_at = utc_now()
    db_async.add(user)
    await db_async.commit()
    assert (
        await async_client.get(f"{BASE}/users/me", headers=squatter)
    ).status_code == 200

    await _start(async_client)
    owner = await async_client.post(
        f"{BASE}/email-code/verify", json={"email": EMAIL, "code": CODE}
    )
    assert owner.status_code == 200
    assert (
        await async_client.get(f"{BASE}/users/me", headers=squatter)
    ).status_code == 401
    user = await _user(db_async)
    assert user is not None
    assert user.staff_access_requested_at is None


async def test_verifying_in_the_session_ends_every_other_session(
    async_client, db_async
):
    from src.auth import service

    mine_login = await _signed_in(async_client)
    mine = _bearer(mine_login)
    user = await _user(db_async)
    assert user is not None
    # A second session on the same limited account (the squatter's).
    _, other_secret = await service.create_session(
        session=db_async, user=user, enforce_approval=False, app_name="auth"
    )
    other_token = (
        await async_client.post(
            f"{BASE}/sessions/access-token", json={"session_token": other_secret}
        )
    ).json()["access_token"]
    other = {"Authorization": f"Bearer {other_token}"}
    assert (
        await async_client.get(f"{BASE}/users/me", headers=other)
    ).status_code == 200

    confirmed = await async_client.post(
        f"{BASE}/users/me/email-verification/confirm",
        headers=mine,
        json={"code": CODE},
    )
    assert confirmed.status_code == 200, confirmed.text
    assert (
        await async_client.get(f"{BASE}/users/me", headers=other)
    ).status_code == 401
    assert (await async_client.get(f"{BASE}/users/me", headers=mine)).status_code == 200


@pytest.mark.parametrize(
    "path",
    [
        "/auth/account/apps",
        "/auth/account/apps/events/join",
        "/auth/account/apps/events/leave",
    ],
)
async def test_a_limited_account_cannot_list_join_or_leave_apps(
    async_client, monkeypatch, path
):
    login = await _signed_in(async_client)
    app_session = await _account_session(async_client, monkeypatch, login)
    for token in (login["session_token"], app_session["session_token"]):
        response = await async_client.post(
            f"/api/v1{path}", json={"session_token": token}
        )
        assert response.status_code == 403, (path, response.text)
        assert response.json()["detail"].startswith("email_verification_required")


async def test_a_limited_account_cannot_start_the_newsletter(async_client, db_async):
    headers = _bearer(await _signed_in(async_client))
    response = await async_client.put(
        f"{BASE}/users/me/newsletter", headers=headers, json={"opt_in": True}
    )
    assert response.status_code == 403
    assert await _row(db_async) is None


async def test_opting_out_never_resets_the_resend_guard(async_client, db_async):
    login = (await _start(async_client, newsletter_opt_in=True)).json()["login"]
    headers = _bearer(login)
    before = await _row(db_async)
    assert before is not None
    sent_at = before.last_confirmation_sent_at
    assert sent_at is not None
    for _ in range(3):
        await async_client.put(
            f"{BASE}/users/me/newsletter", headers=headers, json={"opt_in": False}
        )
    after = await _row(db_async)
    assert after is not None
    assert after.last_confirmation_sent_at == sent_at


async def test_an_account_verified_while_expiring_is_left_alone(async_client, db_async):
    from src.auth import service

    await _start(async_client)
    await _age(db_async, EMAIL, 40)
    user = await _user(db_async)
    assert user is not None
    # The mailbox owner verified after the expiry job read the row.
    user.email_verified_at = utc_now()
    db_async.add(user)
    await db_async.commit()
    done = await service.delete_user(
        session=db_async, user=user, expired_unverified=True
    )
    assert done is False
    kept = await _user(db_async)
    assert kept is not None
    assert kept.is_active


async def test_the_address_is_matched_whatever_its_letter_case(async_client, db_async):
    await _signed_in(async_client)
    again = await _start(async_client, EMAIL.upper())
    assert again.json()["status"] == "code_sent"
    count = await db_async.scalar(
        select(func.count(User.id)).where(func.lower(User.email) == EMAIL)
    )
    assert count == 1
