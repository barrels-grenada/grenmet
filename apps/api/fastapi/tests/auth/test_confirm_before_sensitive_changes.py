"""Issue #3083: email, password and two-step changes need a fresh "Confirm it's you".

The server refuses each change (403 ``recent_sign_in_required``) on a session that is
neither freshly signed in nor freshly confirmed, even when the old proof in the body
is sent. After ``POST /auth/users/me/confirm`` the change goes through with no proof in
the body, the requesting session stays signed in, and a password or email change ends
the other sessions.
"""

import secrets
import uuid
from datetime import timedelta

import pyotp
import pytest
from fakeredis import FakeAsyncRedis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import account_security, app_service, service
from src.auth.lockout import factor_lockout, login_address_lockout, login_lockout
from src.auth.models import Session as AuthSession
from src.auth.models import User
from src.auth.utils import get_password_hash_async, verify_password_async
from src.notifications.models import OutboundEmail
from src.utils.datetime import utc_now
from tests.factories import make_user

CONFIRM = "/api/v1/auth/users/me/confirm"
ME = "/api/v1/auth/users/me"
PASSWORD_URL = "/api/v1/auth/users/me/password"
EMAIL_CODE = "/api/v1/auth/users/me/email-change/code"
TWOFA = "/api/v1/auth/users/me/security/2fa"
RECOVERY = "/api/v1/auth/users/me/security/recovery-codes"
PASSWORD = "password123"
NEW_PASSWORD = "a-brand-new-passphrase-42"
REFUSED_CODE = "recent_sign_in_required"


@pytest.fixture(autouse=True)
def in_memory_lockouts(monkeypatch: pytest.MonkeyPatch) -> None:
    for lock in (login_lockout, login_address_lockout, factor_lockout):
        monkeypatch.setattr(lock, "_client", FakeAsyncRedis(decode_responses=True))
        monkeypatch.setattr(lock, "_enabled", True)


async def _session(db: AsyncSession, user: User, *, old: bool = True):
    """A session of the account app; ``old`` backdates its sign-in an hour."""
    db_session, _ = await service.create_session(
        session=db,
        user=user,
        client_type="web",
        app_name="account",
        enforce_approval=False,
    )
    if old:
        long_ago = utc_now() - timedelta(hours=1)
        db_session.signed_in_at = long_ago
        db_session.created_at = long_ago
        db.add(db_session)
        await db.commit()
    token, _ = service.issue_access_token_for_user(
        user=user,
        expires_delta=service.get_session_access_token_expires_delta(),
        db_session=db_session,
    )
    return db_session, {"Authorization": f"Bearer {token}"}


async def _alive(db: AsyncSession, session_id) -> bool:
    db.expire_all()
    found = await db.scalar(select(AuthSession.id).where(AuthSession.id == session_id))
    return found is not None


async def _notices(db: AsyncSession, address: str) -> list[OutboundEmail]:
    db.expire_all()
    return list(
        (
            await db.scalars(
                select(OutboundEmail).where(OutboundEmail.to_email == address)
            )
        ).all()
    )


async def _two_step_user(db: AsyncSession) -> User:
    user = await make_user(db)
    user.totp_enabled = True
    user.totp_secret = pyotp.random_base32()
    db.add(user)
    await db.commit()
    return user


async def test_email_change_is_refused_without_a_fresh_confirmation(
    async_client, db_async
):
    user = await make_user(db_async)
    old_email = user.email
    _, headers = await _session(db_async, user)

    for method, url, body in (
        ("POST", EMAIL_CODE, {"email": "new-address@example.com"}),
        ("PATCH", ME, {"email": "new-address@example.com", "email_code": "123456"}),
    ):
        refused = await async_client.request(method, url, headers=headers, json=body)
        assert refused.status_code == 403, url
        assert refused.json()["code"] == REFUSED_CODE, url
    await db_async.refresh(user)
    assert user.email == old_email


async def test_email_change_keeps_this_device_and_ends_the_others(
    async_client, db_async, monkeypatch
):
    user = await make_user(db_async)
    this_session, headers = await _session(db_async, user)
    other_session, _ = await _session(db_async, user)
    this_id, other_id = this_session.id, other_session.id
    sent: list[str] = []
    monkeypatch.setattr(
        app_service, "_schedule_code_email", lambda *, code, **_: sent.append(code)
    )

    confirmed = await async_client.post(
        CONFIRM, json={"password": PASSWORD}, headers=headers
    )
    assert confirmed.status_code == 200, confirmed.text
    asked = await async_client.post(
        EMAIL_CODE, headers=headers, json={"email": "new-address@example.com"}
    )
    assert asked.status_code == 200, asked.text
    changed = await async_client.patch(
        ME,
        headers=headers,
        json={"email": "new-address@example.com", "email_code": sent[0]},
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["email"] == "new-address@example.com"

    assert await _alive(db_async, this_id)
    assert not await _alive(db_async, other_id)
    still_in = await async_client.get(ME, headers=headers)
    assert still_in.status_code == 200


async def test_a_name_change_needs_no_confirmation(async_client, db_async):
    user = await make_user(db_async)
    _, headers = await _session(db_async, user)
    response = await async_client.patch(
        ME, headers=headers, json={"first_name": "Renamed"}
    )
    assert response.status_code == 200, response.text


async def test_password_change_is_refused_without_a_fresh_confirmation(
    async_client, db_async
):
    user = await make_user(db_async)
    _, headers = await _session(db_async, user)

    refused = await async_client.patch(
        PASSWORD_URL,
        headers=headers,
        json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
    )
    assert refused.status_code == 403
    assert refused.json()["code"] == REFUSED_CODE
    await db_async.refresh(user)
    assert await verify_password_async(PASSWORD, user.hashed_password)


async def test_password_change_keeps_this_device_and_ends_the_others(
    async_client, db_async
):
    user = await make_user(db_async)
    this_session, headers = await _session(db_async, user)
    other_session, _ = await _session(db_async, user)

    confirmed = await async_client.post(
        CONFIRM, json={"password": PASSWORD}, headers=headers
    )
    assert confirmed.status_code == 200, confirmed.text
    changed = await async_client.patch(
        PASSWORD_URL, headers=headers, json={"new_password": NEW_PASSWORD}
    )
    assert changed.status_code == 200, changed.text

    await db_async.refresh(user)
    assert await verify_password_async(NEW_PASSWORD, user.hashed_password)
    await db_async.refresh(this_session)
    await db_async.refresh(other_session)
    assert this_session.revoked_at is None
    assert other_session.revoked_at is not None
    assert (await async_client.get(ME, headers=headers)).status_code == 200


async def test_a_wrong_current_password_sent_is_still_refused(async_client, db_async):
    user = await make_user(db_async)
    _, headers = await _session(db_async, user, old=False)
    response = await async_client.patch(
        PASSWORD_URL,
        headers=headers,
        json={"current_password": "not-the-password", "new_password": NEW_PASSWORD},
    )
    assert response.status_code == 400


async def test_a_fresh_sign_in_needs_no_separate_confirmation(async_client, db_async):
    user = await make_user(db_async)
    _, headers = await _session(db_async, user, old=False)
    response = await async_client.patch(
        PASSWORD_URL, headers=headers, json={"new_password": NEW_PASSWORD}
    )
    assert response.status_code == 200, response.text


async def test_the_new_password_must_differ_when_no_old_one_is_sent(
    async_client, db_async
):
    user = await make_user(db_async, password=NEW_PASSWORD)
    _, headers = await _session(db_async, user, old=False)
    response = await async_client.patch(
        PASSWORD_URL, headers=headers, json={"new_password": NEW_PASSWORD}
    )
    assert response.status_code == 400


async def test_two_step_changes_are_refused_without_a_fresh_confirmation(
    async_client, db_async
):
    user = await _two_step_user(db_async)
    _, headers = await _session(db_async, user)

    for method, url, body in (
        ("POST", f"{TWOFA}/setup", None),
        ("POST", f"{TWOFA}/disable", {}),
        ("POST", RECOVERY, {}),
    ):
        refused = await async_client.request(method, url, headers=headers, json=body)
        assert refused.status_code == 403, url
        assert refused.json()["code"] == REFUSED_CODE, url
    await db_async.refresh(user)
    assert user.totp_enabled is True


async def test_a_recent_sign_in_alone_cannot_turn_two_step_off_or_mint_codes(
    async_client, db_async
):
    """A sign-in under ten minutes old may have used a recovery code, or have been
    opened before two-step was set up: only the confirm stamp counts here."""
    user = await _two_step_user(db_async)
    _, headers = await _session(db_async, user, old=False)

    for url, body in ((f"{TWOFA}/disable", {}), (RECOVERY, {})):
        refused = await async_client.post(url, headers=headers, json=body)
        assert refused.status_code == 403, url
        assert refused.json()["code"] == REFUSED_CODE, url
    await db_async.refresh(user)
    assert user.totp_enabled is True


async def test_a_passkey_stamp_does_not_stand_for_the_confirmation(
    async_client, db_async
):
    user = await _two_step_user(db_async)
    db_session, headers = await _session(db_async, user)
    db_session.step_up_verified_at = utc_now()
    db_session.step_up_credential_id = uuid.uuid4()
    db_async.add(db_session)
    await db_async.commit()

    refused = await async_client.post(f"{TWOFA}/disable", headers=headers, json={})
    assert refused.status_code == 403


async def test_two_step_can_be_turned_off_and_codes_replaced_after_confirming(
    async_client, db_async
):
    user = await _two_step_user(db_async)
    _, headers = await _session(db_async, user)

    confirmed = await async_client.post(
        CONFIRM,
        json={"password": PASSWORD, "code": pyotp.TOTP(user.totp_secret).now()},
        headers=headers,
    )
    assert confirmed.status_code == 200, confirmed.text

    codes = await async_client.post(RECOVERY, headers=headers, json={})
    assert codes.status_code == 200, codes.text
    assert len(codes.json()["codes"]) == 8
    off = await async_client.post(f"{TWOFA}/disable", headers=headers, json={})
    assert off.status_code == 200, off.text
    await db_async.refresh(user)
    assert user.totp_enabled is False


async def test_a_passwordless_account_cannot_change_a_password(async_client, db_async):
    user = await make_user(db_async)
    user.hashed_password = await get_password_hash_async(secrets.token_urlsafe(32))
    user.password_setup_pending = True
    db_async.add(user)
    await db_async.commit()
    _, headers = await _session(db_async, user, old=False)
    other_session, _ = await _session(db_async, user, old=False)
    other_id = other_session.id
    before = user.hashed_password
    address = user.email

    response = await async_client.patch(
        PASSWORD_URL, headers=headers, json={"new_password": NEW_PASSWORD}
    )

    assert response.status_code == 400
    assert "no password" in response.json()["detail"]
    await db_async.refresh(user)
    assert user.hashed_password == before
    assert await _alive(db_async, other_id)
    assert await _notices(db_async, address) == []


async def test_enrolling_starts_only_after_confirming(async_client, db_async):
    user = await make_user(db_async)
    _, headers = await _session(db_async, user)
    refused = await async_client.post(f"{TWOFA}/setup", headers=headers)
    assert refused.status_code == 403
    assert refused.json()["code"] == REFUSED_CODE

    await async_client.post(CONFIRM, json={"password": PASSWORD}, headers=headers)
    started = await async_client.post(f"{TWOFA}/setup", headers=headers)
    # Past the gate: 200, or 503 where no authenticator storage is set up (CI).
    assert started.status_code in (200, 503), started.text


async def test_a_recovery_code_sign_in_can_turn_two_step_off_and_mint_codes(
    async_client, db_async
):
    """The authenticator is lost: someone who signs in with a recovery code has no
    confirm stamp (it refuses recovery codes) but the password plus a recovery code in
    the body proves it, as before this change."""
    user = await _two_step_user(db_async)
    user.mfa_recovery_hashes = [
        account_security.recovery_hash(code)
        for code in ("RECOVERYCODE1", "RECOVERYCODE2", "RECOVERYCODE3")
    ]
    db_async.add(user)
    await db_async.commit()

    signed_in = await async_client.post(
        "/api/v1/auth/sessions",
        json={"email": user.email, "password": PASSWORD, "totp_code": "RECOVERYCODE1"},
    )
    assert signed_in.status_code == 200, signed_in.text
    headers = {"Authorization": f"Bearer {signed_in.json()['access_token']}"}
    # No proof and no stamp: still refused.
    assert (
        await async_client.post(f"{TWOFA}/disable", headers=headers, json={})
    ).status_code == 403

    fresh = await async_client.post(
        RECOVERY,
        headers=headers,
        json={"password": PASSWORD, "code": "RECOVERYCODE2"},
    )
    assert fresh.status_code == 200, fresh.text
    assert len(fresh.json()["codes"]) == 8
    new_code = fresh.json()["codes"][0]

    wrong = await async_client.post(
        f"{TWOFA}/disable",
        headers=headers,
        json={"password": "not-the-password", "code": new_code},
    )
    assert wrong.status_code == 400
    off = await async_client.post(
        f"{TWOFA}/disable",
        headers=headers,
        json={"password": PASSWORD, "code": new_code},
    )
    assert off.status_code == 200, off.text
    await db_async.refresh(user)
    assert user.totp_enabled is False


async def test_an_admin_step_up_stamp_is_not_a_confirmation(async_client, db_async):
    """A console session that stepped up with the authenticator holds
    ``step_up_verified_at`` but never passed "Confirm it's you"."""
    user = await _two_step_user(db_async)
    db_session, headers = await _session(db_async, user)
    db_session.step_up_verified_at = utc_now()
    db_async.add(db_session)
    await db_async.commit()

    refused = (
        await async_client.patch(
            PASSWORD_URL, headers=headers, json={"new_password": NEW_PASSWORD}
        ),
        await async_client.post(f"{TWOFA}/disable", headers=headers, json={}),
        await async_client.post(RECOVERY, headers=headers, json={}),
        await async_client.post(
            EMAIL_CODE, headers=headers, json={"email": "new-address@example.com"}
        ),
    )
    assert [response.status_code for response in refused] == [403, 403, 403, 403]


async def test_confirming_writes_its_own_stamp(async_client, db_async):
    user = await make_user(db_async)
    db_session, headers = await _session(db_async, user)
    session_id = db_session.id
    confirmed = await async_client.post(
        CONFIRM, json={"password": PASSWORD}, headers=headers
    )
    assert confirmed.status_code == 200
    db_async.expire_all()
    row = await db_async.get(AuthSession, session_id)
    assert row.identity_confirmed_at is not None
    assert row.step_up_verified_at is not None


async def test_disable_is_refused_when_two_step_is_already_off(async_client, db_async):
    user = await _two_step_user(db_async)
    _, headers = await _session(db_async, user)
    confirmed = await async_client.post(
        CONFIRM,
        json={"password": PASSWORD, "code": pyotp.TOTP(user.totp_secret).now()},
        headers=headers,
    )
    assert confirmed.status_code == 200, confirmed.text
    first = await async_client.post(f"{TWOFA}/disable", headers=headers, json={})
    assert first.status_code == 200, first.text

    again = await async_client.post(f"{TWOFA}/disable", headers=headers, json={})
    assert again.status_code == 400, again.text
