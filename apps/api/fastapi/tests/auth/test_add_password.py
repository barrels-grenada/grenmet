"""Issue #3078: a code-only account adds its first password without a second email.

A session that proved the mailbox a moment ago (an emailed-code sign-in, or a step-up,
inside ``AUTH_STEP_UP_MAX_AGE_MINUTES``) sets the password directly. An older session
asks for a code emailed to the account, on the same page. A stolen older session cannot
add a password silently, and the account is always told (``PASSWORD_SET`` notice).
"""

from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from src.auth import app_service, password_add, service, step_up
from src.auth.config import auth_settings
from src.auth.models import Session as AuthSession
from src.auth.utils import verify_password
from src.notifications.models import OutboundEmail
from src.rate_limit import limiter
from src.utils.datetime import utc_now
from tests.factories import make_user

SET = "/api/v1/auth/users/me/password"
CODE = "/api/v1/auth/users/me/password/code"
SECURITY = "/api/v1/auth/users/me/security"
NEW_PASSWORD = "a-brand-new-passphrase-01"


async def _code_only_user(db, **kwargs):
    user = await make_user(db, **kwargs)
    user.password_setup_pending = True
    await db.commit()
    return user


async def _signed_in(
    db,
    user,
    *,
    code_age: timedelta | None = None,
    step_up_age: timedelta | None = None,
):
    """A session whose email-code proof is ``code_age`` old (None: no code sign-in)."""
    now = utc_now()
    db_session, _ = await service.create_session(
        session=db,
        user=user,
        client_type="web",
        app_name="auth",
        enforce_approval=False,
        email_code_verified_at=None if code_age is None else now - code_age,
    )
    if step_up_age is not None:
        db_session.identity_confirmed_at = datetime.now(UTC) - step_up_age
        db.add(db_session)
        await db.commit()
    token, _ = service.issue_access_token_for_user(
        user=user,
        expires_delta=service.get_session_access_token_expires_delta(),
        db_session=db_session,
    )
    return db_session, {"Authorization": f"Bearer {token}"}


def _capture_code_emails(monkeypatch) -> list[tuple[str, str]]:
    sent: list[tuple[str, str]] = []

    def capture(*, email: str, code: str, **_options: str) -> None:
        sent.append((email, code))

    monkeypatch.setattr(app_service, "_schedule_code_email", capture)
    return sent


async def _notices_to(db, address: str) -> list[OutboundEmail]:
    return list(
        (
            await db.scalars(
                select(OutboundEmail).where(OutboundEmail.to_email == address)
            )
        ).all()
    )


class _OncePerKey:
    def __init__(self) -> None:
        self.seen: set[str] = set()

    async def allow(self, key: str) -> bool:
        if key in self.seen:
            return False
        self.seen.add(key)
        return True


async def test_fresh_code_sign_in_sets_the_password_with_no_second_email(
    async_client, db_async
):
    user = await _code_only_user(db_async)
    this_session, headers = await _signed_in(
        db_async, user, code_age=timedelta(minutes=1)
    )
    other_session, _ = await _signed_in(db_async, user, code_age=timedelta(minutes=1))

    response = await async_client.post(
        SET, json={"new_password": NEW_PASSWORD}, headers=headers
    )

    assert response.status_code == 200
    await db_async.refresh(user)
    assert verify_password(NEW_PASSWORD, user.hashed_password)
    assert user.password_setup_pending is False
    assert user.password_changed_at is not None
    # Only the notice is queued: no verification link and no code email.
    notices = await _notices_to(db_async, user.email)
    assert [n.subject for n in notices] == ["A password was set on your account"]
    assert notices[0].transactional is True
    # This session stays; every other one ends.
    await db_async.refresh(this_session)
    await db_async.refresh(other_session)
    assert this_session.revoked_at is None
    assert other_session.revoked_at is not None


async def test_the_new_password_signs_in(async_client, db_async):
    user = await _code_only_user(db_async)
    _, headers = await _signed_in(db_async, user, code_age=timedelta(minutes=1))
    response = await async_client.post(
        SET, json={"new_password": NEW_PASSWORD}, headers=headers
    )
    assert response.status_code == 200, response.text
    await db_async.refresh(user)

    assert await service.authenticate(
        session=db_async, email=user.email, password=NEW_PASSWORD
    )


async def test_fresh_step_up_also_counts(async_client, db_async):
    user = await _code_only_user(db_async)
    _, headers = await _signed_in(db_async, user, step_up_age=timedelta(minutes=2))

    response = await async_client.post(
        SET, json={"new_password": NEW_PASSWORD}, headers=headers
    )

    assert response.status_code == 200, response.text


async def test_an_admin_step_up_stamp_does_not_count(async_client, db_async):
    user = await _code_only_user(db_async)
    db_session, headers = await _signed_in(db_async, user)
    db_session.step_up_verified_at = datetime.now(UTC) - timedelta(minutes=1)
    db_async.add(db_session)
    await db_async.commit()

    response = await async_client.post(
        SET, json={"new_password": NEW_PASSWORD}, headers=headers
    )

    assert response.status_code == 403
    assert response.json()["code"] == "password_proof_required"


async def test_old_step_up_does_not_count(async_client, db_async):
    user = await _code_only_user(db_async)
    stale = timedelta(minutes=auth_settings.AUTH_STEP_UP_MAX_AGE_MINUTES + 1)
    _, headers = await _signed_in(db_async, user, step_up_age=stale)

    response = await async_client.post(
        SET, json={"new_password": NEW_PASSWORD}, headers=headers
    )

    assert response.status_code == 403
    assert response.json()["code"] == password_add.PROOF_REQUIRED_CODE


async def test_stale_session_is_refused_until_a_code_is_entered(
    async_client, db_async, monkeypatch
):
    user = await _code_only_user(db_async)
    stale = timedelta(minutes=auth_settings.AUTH_STEP_UP_MAX_AGE_MINUTES + 5)
    _, headers = await _signed_in(db_async, user, code_age=stale)
    sent = _capture_code_emails(monkeypatch)

    refused = await async_client.post(
        SET, json={"new_password": NEW_PASSWORD}, headers=headers
    )
    assert refused.status_code == 403
    assert refused.json()["code"] == password_add.PROOF_REQUIRED_CODE
    await db_async.refresh(user)
    assert user.password_setup_pending is True

    started = await async_client.post(CODE, headers=headers)
    assert started.status_code == 200
    assert len(sent) == 1
    mailed_to, code = sent[0]
    assert mailed_to == user.email

    other = "000000" if code != "000000" else "111111"
    wrong = await async_client.post(
        SET,
        json={"new_password": NEW_PASSWORD, "email_code": other},
        headers=headers,
    )
    assert wrong.status_code == 400
    await db_async.refresh(user)
    assert user.password_setup_pending is True

    done = await async_client.post(
        SET, json={"new_password": NEW_PASSWORD, "email_code": code}, headers=headers
    )
    assert done.status_code == 200
    await db_async.refresh(user)
    assert verify_password(NEW_PASSWORD, user.hashed_password)
    notices = await _notices_to(db_async, user.email)
    assert [n.subject for n in notices] == ["A password was set on your account"]


async def test_a_code_cannot_be_reused(async_client, db_async, monkeypatch):
    user = await _code_only_user(db_async)
    _, headers = await _signed_in(db_async, user)
    sent = _capture_code_emails(monkeypatch)
    await async_client.post(CODE, headers=headers)
    code = sent[0][1]
    first = await async_client.post(
        SET, json={"new_password": NEW_PASSWORD, "email_code": code}, headers=headers
    )
    assert first.status_code == 200

    user.password_setup_pending = True
    await db_async.commit()
    again = await async_client.post(
        SET, json={"new_password": NEW_PASSWORD, "email_code": code}, headers=headers
    )

    assert again.status_code == 400


async def test_an_account_with_a_password_is_refused(async_client, db_async):
    user = await make_user(db_async)
    before = user.hashed_password
    _, headers = await _signed_in(db_async, user, code_age=timedelta(minutes=1))

    response = await async_client.post(
        SET, json={"new_password": NEW_PASSWORD}, headers=headers
    )

    assert response.status_code == 400
    assert "change" in response.json()["detail"].lower()
    await db_async.refresh(user)
    assert user.hashed_password == before
    assert await _notices_to(db_async, user.email) == []


async def test_code_is_not_sent_to_an_account_with_a_password(
    async_client, db_async, monkeypatch
):
    user = await make_user(db_async)
    _, headers = await _signed_in(db_async, user)
    sent = _capture_code_emails(monkeypatch)

    response = await async_client.post(CODE, headers=headers)

    assert response.status_code == 400
    assert sent == []


async def test_code_requests_are_rate_limited(async_client, db_async, monkeypatch):
    user = await _code_only_user(db_async)
    _, headers = await _signed_in(db_async, user)
    _capture_code_emails(monkeypatch)
    monkeypatch.setattr(password_add, "email_code_cooldown", _OncePerKey())

    first = await async_client.post(CODE, headers=headers)
    second = await async_client.post(CODE, headers=headers)

    assert (first.status_code, second.status_code) == (200, 429)


async def test_the_endpoint_is_rate_limited_per_account(
    async_client, db_async, monkeypatch
):
    user = await _code_only_user(db_async)
    stale = timedelta(minutes=60)
    _, headers = await _signed_in(db_async, user, code_age=stale)
    monkeypatch.setattr(limiter, "enabled", True)

    statuses = [
        (
            await async_client.post(
                SET, json={"new_password": NEW_PASSWORD}, headers=headers
            )
        ).status_code
        for _ in range(6)
    ]

    assert statuses == [403, 403, 403, 403, 403, 429]


async def test_wrong_codes_lock_the_account_out(async_client, db_async, monkeypatch):
    user = await _code_only_user(db_async)
    _, headers = await _signed_in(db_async, user, code_age=timedelta(minutes=60))
    _capture_code_emails(monkeypatch)
    locked: list[str] = []

    async def fake_locked(address: str, _key: str) -> bool:
        return address in locked

    async def fake_failure(address: str, _key: str) -> None:
        locked.append(address)

    monkeypatch.setattr(password_add, "sign_in_locked", fake_locked)
    monkeypatch.setattr(password_add, "record_sign_in_failure", fake_failure)

    first = await async_client.post(
        SET,
        json={"new_password": NEW_PASSWORD, "email_code": "000000"},
        headers=headers,
    )
    second = await async_client.post(
        SET,
        json={"new_password": NEW_PASSWORD, "email_code": "000000"},
        headers=headers,
    )

    assert first.status_code == 400
    assert locked == [user.email]
    assert second.status_code == 429


async def test_two_step_account_needs_a_two_step_session(async_client, db_async):
    """A superuser (or anyone) with an authenticator keeps its second factor: a
    session that did not pass it cannot add a password, however fresh."""
    user = await _code_only_user(db_async, superuser=True)
    user.totp_enabled = True
    await db_async.commit()
    _, headers = await _signed_in(db_async, user, code_age=timedelta(minutes=1))

    response = await async_client.post(
        SET, json={"new_password": NEW_PASSWORD}, headers=headers
    )

    assert response.status_code == 403
    await db_async.refresh(user)
    assert user.password_setup_pending is True


async def test_two_step_session_may_add_a_password(async_client, db_async):
    user = await _code_only_user(db_async, superuser=True)
    user.totp_enabled = True
    await db_async.commit()
    db_session, headers = await _signed_in(
        db_async, user, code_age=timedelta(minutes=1)
    )
    db_session.mfa_verified_at = utc_now()
    db_async.add(db_session)
    await db_async.commit()

    response = await async_client.post(
        SET, json={"new_password": NEW_PASSWORD}, headers=headers
    )

    assert response.status_code == 200


async def test_short_password_is_refused(async_client, db_async):
    user = await _code_only_user(db_async)
    _, headers = await _signed_in(db_async, user)

    response = await async_client.post(
        SET, json={"new_password": "short"}, headers=headers
    )

    assert response.status_code == 422


async def test_security_read_says_whether_the_proof_is_fresh(async_client, db_async):
    user = await _code_only_user(db_async)
    _, fresh = await _signed_in(db_async, user, code_age=timedelta(minutes=1))
    _, stale = await _signed_in(db_async, user, code_age=timedelta(minutes=60))

    assert (await async_client.get(SECURITY, headers=fresh)).json()[
        "password_proof_fresh"
    ] is True
    assert (await async_client.get(SECURITY, headers=stale)).json()[
        "password_proof_fresh"
    ] is False


async def test_a_handoff_session_keeps_the_code_sign_in_proof(
    async_client, db_async, monkeypatch
):
    """The account app's own session comes from a handoff; it must carry the proof."""
    from pydantic import SecretStr

    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db_async)

    monkeypatch.setattr(
        auth_settings, "ACCOUNT_SSO_CLIENT_SECRET", SecretStr("acct-secret-01")
    )
    user = await _code_only_user(db_async)
    source, _ = await _signed_in(db_async, user, code_age=timedelta(minutes=1))
    _, secret = await service.create_session(
        session=db_async,
        user=user,
        app_name="auth",
        email_code_verified_at=source.email_code_verified_at,
    )
    base = "/api/v1/auth/apps/account"
    started = await async_client.post(
        f"{base}/handoff", json={"session_token": secret, "state": "s" * 24}
    )
    assert started.status_code == 200, started.text
    redeemed = await async_client.post(
        f"{base}/handoff/redeem",
        json={
            "code": started.json()["code"],
            "state": "s" * 24,
            "client_secret": "acct-secret-01",
        },
    )
    assert redeemed.status_code == 200, redeemed.text
    row = await db_async.scalar(
        select(AuthSession).where(
            AuthSession.user_id == user.id, AuthSession.app_name == "account"
        )
    )
    assert row is not None
    assert step_up.is_fresh(row.email_code_verified_at)


async def test_a_handoff_to_another_app_does_not_carry_the_proof(
    async_client, db_async, monkeypatch
):
    from pydantic import SecretStr

    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db_async)
    monkeypatch.setattr(
        auth_settings, "EVENTS_SSO_CLIENT_SECRET", SecretStr("events-secret-01")
    )
    user = await _code_only_user(db_async)
    source, _ = await _signed_in(db_async, user, code_age=timedelta(minutes=1))
    _, secret = await service.create_session(
        session=db_async,
        user=user,
        app_name="auth",
        email_code_verified_at=source.email_code_verified_at,
    )
    base = "/api/v1/auth/apps/events"
    started = await async_client.post(
        f"{base}/handoff",
        json={"session_token": secret, "state": "s" * 24, "join": True},
    )
    assert started.status_code == 200, started.text
    redeemed = await async_client.post(
        f"{base}/handoff/redeem",
        json={
            "code": started.json()["code"],
            "state": "s" * 24,
            "client_secret": "events-secret-01",
        },
    )
    assert redeemed.status_code == 200, redeemed.text
    row = await db_async.scalar(
        select(AuthSession).where(
            AuthSession.user_id == user.id, AuthSession.app_name == "events"
        )
    )
    assert row is not None
    assert row.email_code_verified_at is None
