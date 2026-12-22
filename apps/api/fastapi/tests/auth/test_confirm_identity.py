"""Issue #3083: "Confirm it's you" replaces signing in again before a sensitive act.

The person stays signed in. A proof stamps the request's own session
(``step_up_verified_at``) and ``DELETE /auth/users/me`` accepts that stamp in place of
a recent sign-in. A password account types its password, a code-only account an emailed
code, and two-step accounts also an authenticator code. A stolen cookie alone passes
nothing.
"""

import secrets
from datetime import UTC, datetime, timedelta

import pyotp
import pytest
from fakeredis import FakeAsyncRedis
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import account_security, app_service, service
from src.auth.config import auth_settings
from src.auth.lockout import factor_lockout, login_address_lockout, login_lockout
from src.auth.models import Session as AuthSession
from src.auth.models import User
from src.auth.utils import get_password_hash_async
from src.exceptions import AppException
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.totp_codes import wrong_authenticator_code

CONFIRM = "/api/v1/auth/users/me/confirm"
CODE = "/api/v1/auth/users/me/confirm/code"
DELETE = "/api/v1/auth/users/me"
PASSWORD = "password123"


@pytest.fixture(autouse=True)
def in_memory_lockouts(monkeypatch: pytest.MonkeyPatch) -> None:
    """Lockouts are off without Redis (CI has none), so give each test its own."""
    for lock in (login_lockout, login_address_lockout, factor_lockout):
        monkeypatch.setattr(lock, "_client", FakeAsyncRedis(decode_responses=True))
        monkeypatch.setattr(lock, "_enabled", True)


async def _code_only(db: AsyncSession, *, two_step: bool = False) -> User:
    user = await make_user(db)
    user.hashed_password = await get_password_hash_async(secrets.token_urlsafe(32))
    user.password_setup_pending = True
    if two_step:
        user.totp_enabled = True
        user.totp_secret = pyotp.random_base32()
    db.add(user)
    await db.commit()
    return user


async def _with_two_step(db: AsyncSession) -> User:
    user = await make_user(db)
    user.totp_enabled = True
    user.totp_secret = pyotp.random_base32()
    db.add(user)
    await db.commit()
    return user


async def _old_session(db: AsyncSession, user: User):
    """A session first signed in to an hour ago: too old to delete an account."""
    db_session, _ = await service.create_session(
        session=db,
        user=user,
        client_type="web",
        app_name="account",
        enforce_approval=False,
    )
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


def _capture_emails(monkeypatch) -> list[str]:
    codes: list[str] = []

    def capture(*, code: str, **_options: str) -> None:
        codes.append(code)

    monkeypatch.setattr(app_service, "_schedule_code_email", capture)
    return codes


def _totp(user: User) -> str:
    return pyotp.TOTP(user.totp_secret).now()


async def _stamp(db: AsyncSession, db_session: AuthSession):
    await db.refresh(db_session)
    return db_session.step_up_verified_at


async def test_an_old_session_cannot_delete_until_it_confirms(async_client, db_async):
    user = await make_user(db_async)
    db_session, headers = await _old_session(db_async, user)

    refused = await async_client.request("DELETE", DELETE, headers=headers, json={})
    assert refused.status_code == 403
    assert refused.json()["code"] == "recent_sign_in_required"

    confirmed = await async_client.post(
        CONFIRM, json={"password": PASSWORD}, headers=headers
    )
    assert confirmed.status_code == 200, confirmed.text
    assert await _stamp(db_async, db_session) is not None

    deleted = await async_client.request("DELETE", DELETE, headers=headers, json={})
    assert deleted.status_code == 200, deleted.text


async def test_confirming_keeps_every_session_signed_in(async_client, db_async):
    user = await make_user(db_async)
    this_session, headers = await _old_session(db_async, user)
    other_session, other_headers = await _old_session(db_async, user)

    confirmed = await async_client.post(
        CONFIRM, json={"password": PASSWORD}, headers=headers
    )
    assert confirmed.status_code == 200

    await db_async.refresh(this_session)
    await db_async.refresh(other_session)
    assert this_session.revoked_at is None
    assert other_session.revoked_at is None
    # Only the confirming session is stamped: the other one still has to confirm.
    assert other_session.step_up_verified_at is None
    refused = await async_client.request(
        "DELETE", DELETE, headers=other_headers, json={}
    )
    assert refused.status_code == 403


async def test_a_wrong_password_confirms_nothing(async_client, db_async):
    user = await make_user(db_async)
    db_session, headers = await _old_session(db_async, user)

    response = await async_client.post(
        CONFIRM, json={"password": "not-the-password"}, headers=headers
    )
    assert response.status_code == 400
    assert await _stamp(db_async, db_session) is None
    missing = await async_client.post(CONFIRM, json={}, headers=headers)
    assert missing.status_code == 400
    assert await _stamp(db_async, db_session) is None


async def test_a_confirmation_runs_out_after_the_step_up_window(async_client, db_async):
    user = await make_user(db_async)
    db_session, headers = await _old_session(db_async, user)
    db_session.step_up_verified_at = datetime.now(UTC) - timedelta(
        minutes=auth_settings.AUTH_STEP_UP_MAX_AGE_MINUTES + 1
    )
    db_async.add(db_session)
    await db_async.commit()

    refused = await async_client.request("DELETE", DELETE, headers=headers, json={})
    assert refused.status_code == 403
    assert refused.json()["code"] == "recent_sign_in_required"


async def test_two_step_needs_a_current_authenticator_code(async_client, db_async):
    user = await _with_two_step(db_async)
    db_session, headers = await _old_session(db_async, user)

    no_code = await async_client.post(
        CONFIRM, json={"password": PASSWORD}, headers=headers
    )
    assert no_code.status_code == 400
    wrong = wrong_authenticator_code(user.totp_secret)
    bad_code = await async_client.post(
        CONFIRM, json={"password": PASSWORD, "code": wrong}, headers=headers
    )
    assert bad_code.status_code == 400
    assert await _stamp(db_async, db_session) is None

    good = await async_client.post(
        CONFIRM, json={"password": PASSWORD, "code": _totp(user)}, headers=headers
    )
    assert good.status_code == 200, good.text
    assert await _stamp(db_async, db_session) is not None


async def test_a_recovery_code_is_not_a_confirmation(async_client, db_async):
    user = await _with_two_step(db_async)
    user.mfa_recovery_hashes = [account_security.recovery_hash("RECOVERYCODE1")]
    db_async.add(user)
    await db_async.commit()
    db_session, headers = await _old_session(db_async, user)

    response = await async_client.post(
        CONFIRM, json={"password": PASSWORD, "code": "RECOVERYCODE1"}, headers=headers
    )
    assert response.status_code in (400, 422)
    assert await _stamp(db_async, db_session) is None


async def test_a_code_only_account_confirms_with_an_emailed_code(
    async_client, db_async, monkeypatch
):
    sent = _capture_emails(monkeypatch)
    user = await _code_only(db_async)
    db_session, headers = await _old_session(db_async, user)

    # A stolen cookie alone cannot pass: no code, no confirmation.
    assert (
        await async_client.post(CONFIRM, json={}, headers=headers)
    ).status_code == 400
    assert (
        await async_client.post(CONFIRM, json={"password": PASSWORD}, headers=headers)
    ).status_code == 400

    assert (await async_client.post(CODE, headers=headers)).status_code == 200
    assert len(sent) == 1
    wrong = "000000" if sent[0] != "000000" else "111111"
    bad = await async_client.post(CONFIRM, json={"email_code": wrong}, headers=headers)
    assert bad.status_code == 400
    assert await _stamp(db_async, db_session) is None

    good = await async_client.post(
        CONFIRM, json={"email_code": sent[0]}, headers=headers
    )
    assert good.status_code == 200, good.text
    assert await _stamp(db_async, db_session) is not None
    # The emailed code works once.
    again = await async_client.post(
        CONFIRM, json={"email_code": sent[0]}, headers=headers
    )
    assert again.status_code == 400
    deleted = await async_client.request("DELETE", DELETE, headers=headers, json={})
    assert deleted.status_code == 200, deleted.text


async def test_code_only_with_two_step_needs_both_and_a_wrong_factor_keeps_the_email(
    async_client, db_async, monkeypatch
):
    sent = _capture_emails(monkeypatch)
    user = await _code_only(db_async, two_step=True)
    db_session, headers = await _old_session(db_async, user)
    await async_client.post(CODE, headers=headers)

    only_email = await async_client.post(
        CONFIRM, json={"email_code": sent[0]}, headers=headers
    )
    assert only_email.status_code == 400
    wrong = wrong_authenticator_code(user.totp_secret)
    wrong_factor = await async_client.post(
        CONFIRM, json={"email_code": sent[0], "code": wrong}, headers=headers
    )
    assert wrong_factor.status_code == 400
    assert await _stamp(db_async, db_session) is None

    # The emailed code survived the wrong authenticator code.
    good = await async_client.post(
        CONFIRM, json={"email_code": sent[0], "code": _totp(user)}, headers=headers
    )
    assert good.status_code == 200, good.text
    assert await _stamp(db_async, db_session) is not None


async def test_a_password_account_cannot_ask_for_an_emailed_code(
    async_client, db_async, monkeypatch
):
    sent = _capture_emails(monkeypatch)
    user = await make_user(db_async)
    _, headers = await _old_session(db_async, user)

    response = await async_client.post(CODE, headers=headers)
    assert response.status_code == 400
    assert sent == []


@pytest.mark.usefixtures("db_async")
async def test_the_routes_need_a_signed_in_session(async_client):
    assert (await async_client.post(CONFIRM, json={})).status_code == 401
    assert (await async_client.post(CODE)).status_code == 401


async def test_repeated_wrong_passwords_lock_the_confirmation(async_client, db_async):
    user = await make_user(db_async)
    db_session, headers = await _old_session(db_async, user)

    statuses = [
        (
            await async_client.post(
                CONFIRM, json={"password": "wrong-guess-1"}, headers=headers
            )
        ).status_code
        for _ in range(12)
    ]
    assert statuses[0] == 400
    assert statuses[-1] == 429
    # Locked: even the right password is refused, and nothing is stamped.
    right = await async_client.post(
        CONFIRM, json={"password": PASSWORD}, headers=headers
    )
    assert right.status_code == 429
    assert await _stamp(db_async, db_session) is None


async def test_a_confirmation_still_opens_account_deletion_but_not_passkey_changes(
    db_async,
):
    """The confirm stamp counts for deletion, and only there: passkey changes ask
    ``require_recent_sign_in`` to ignore it (a stamp can rest on an emailed code)."""
    user = await make_user(db_async)
    db_session, headers = await _old_session(db_async, user)
    token = headers["Authorization"].removeprefix("Bearer ")
    db_session.step_up_verified_at = utc_now()
    db_async.add(db_session)
    await db_async.commit()
    # An admin step-up stamp alone is not a confirmation (#3083).
    with pytest.raises(AppException):
        await account_security.require_recent_sign_in(db_async, user, token)
    db_session.identity_confirmed_at = utc_now()
    db_async.add(db_session)
    await db_async.commit()

    await account_security.require_recent_sign_in(db_async, user, token)
    with pytest.raises(
        Exception, match="confirm it's you before deleting your account"
    ) as refused:
        await account_security.require_recent_sign_in(
            db_async, user, token, accept_confirmation=False
        )
    assert getattr(refused.value, "extra", {}).get("code") == "recent_sign_in_required"


async def _audit_actions(db: AsyncSession, user: User) -> list[str]:
    from sqlalchemy import select

    from src.audit.models import AuditEntry

    result = await db.execute(
        select(AuditEntry.action).where(
            AuditEntry.record_type == "account_security",
            AuditEntry.record_id == str(user.id),
        )
    )
    return list(result.scalars().all())


async def test_a_wrong_proof_is_audited_as_identity_confirm_failed(
    async_client, db_async
):
    """#3159: step-up writes ``step_up_failed``; a failed confirmation does too."""
    user = await make_user(db_async)
    _, headers = await _old_session(db_async, user)

    response = await async_client.post(
        CONFIRM, json={"password": "not-the-password"}, headers=headers
    )
    assert response.status_code == 400
    actions = await _audit_actions(db_async, user)
    assert "identity_conf_failed" in actions
    assert "identity_confirmed" not in actions


async def test_a_wrong_authenticator_code_is_audited_as_identity_confirm_failed(
    async_client, db_async
):
    user = await _with_two_step(db_async)
    _, headers = await _old_session(db_async, user)
    wrong = wrong_authenticator_code(user.totp_secret)

    response = await async_client.post(
        CONFIRM, json={"password": PASSWORD, "code": wrong}, headers=headers
    )
    assert response.status_code == 400
    assert "identity_conf_failed" in await _audit_actions(db_async, user)


async def test_a_refresh_keeps_the_confirmation_without_two_step(db_async):
    """#3192: a session with no two-step check keeps its confirmation across a refresh,
    with the same time, so the window does not restart; the step-up stamp stays off."""
    user = await make_user(db_async)
    old, _ = await service.create_session(
        session=db_async,
        user=user,
        client_type="web",
        app_name="account",
        enforce_approval=False,
    )
    stamp = datetime.now(UTC) - timedelta(minutes=2)
    old.identity_confirmed_at = stamp
    old.step_up_verified_at = stamp
    db_async.add(old)
    await db_async.commit()

    new, _ = await service.rotate_session(session=db_async, db_session=old, user=user)
    await db_async.refresh(new)
    assert new.identity_confirmed_at == stamp
    # The step-up stamp stands on a factor check; none was made, so it is not carried.
    assert new.step_up_verified_at is None
    assert new.mfa_verified_at is None


async def test_a_refresh_does_not_invent_a_confirmation(db_async):
    user = await make_user(db_async)
    old, _ = await service.create_session(
        session=db_async,
        user=user,
        client_type="web",
        app_name="account",
        enforce_approval=False,
    )
    new, _ = await service.rotate_session(session=db_async, db_session=old, user=user)
    assert new.identity_confirmed_at is None


async def test_a_wrong_emailed_code_is_counted_and_audited(
    async_client, db_async, monkeypatch
):
    """#3679: the emailed-code branch fails like the password one: audited as
    ``identity_conf_failed``, counted on the sign-in lockout, no stamp."""
    from src.auth import confirm_identity, lockout

    sent = _capture_emails(monkeypatch)
    counted: list[str] = []
    real_record = lockout.record_sign_in_failure

    async def record(email: str, address: str) -> bool:
        counted.append(email)
        return await real_record(email, address)

    monkeypatch.setattr(confirm_identity, "record_sign_in_failure", record)
    user = await _code_only(db_async)
    db_session, headers = await _old_session(db_async, user)
    await async_client.post(CODE, headers=headers)
    wrong = "000000" if sent[0] != "000000" else "111111"

    response = await async_client.post(
        CONFIRM, json={"email_code": wrong}, headers=headers
    )
    assert response.status_code == 400
    assert await _stamp(db_async, db_session) is None
    actions = await _audit_actions(db_async, user)
    assert "identity_conf_failed" in actions
    assert "identity_confirmed" not in actions
    assert counted == [user.email]


async def test_a_studio_refresh_keeps_the_confirmation(db_async):
    """#3679: a Bookings Studio session (``app="bookings"``) keeps its confirmation
    across a refresh, like an account session, and gains no step-up stamp."""
    user = await make_user(db_async)
    old, _ = await service.create_session(
        session=db_async,
        user=user,
        client_type="web",
        app_name="bookings",
        enforce_approval=False,
    )
    stamp = datetime.now(UTC) - timedelta(minutes=2)
    old.identity_confirmed_at = stamp
    old.step_up_verified_at = stamp
    db_async.add(old)
    await db_async.commit()

    new, _ = await service.rotate_session(session=db_async, db_session=old, user=user)
    await db_async.refresh(new)
    assert new.app_name == "bookings"
    assert new.identity_confirmed_at == stamp
    assert new.step_up_verified_at is None


async def test_turning_two_step_on_clears_every_confirmation(
    db_async, monkeypatch: pytest.MonkeyPatch
):
    """#3679: a password-only confirmation made before two-step was on is not proof of
    the new factor, so activation clears it on every session of the account (and the
    step-up stamp it wrote), and ``require_confirmation`` asks again."""
    from cryptography.fernet import Fernet

    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )
    user = await make_user(db_async)
    account_session, account_headers = await _old_session(db_async, user)
    studio_session, _ = await service.create_session(
        session=db_async,
        user=user,
        client_type="web",
        app_name="bookings",
        enforce_approval=False,
    )
    stamp = datetime.now(UTC) - timedelta(minutes=1)
    for db_session in (account_session, studio_session):
        db_session.identity_confirmed_at = stamp
        db_session.step_up_verified_at = stamp
        db_async.add(db_session)
    await db_async.commit()
    token = account_headers["Authorization"].removeprefix("Bearer ")
    # Confirmed before: the check passes.
    await account_security.require_confirmation(db_async, user, token)

    secret = await service.begin_totp_setup(session=db_async, user=user)
    assert await service.activate_totp(
        session=db_async,
        user=user,
        code=pyotp.TOTP(secret).now(),
        keep_session_id=account_session.id,
    )

    for db_session in (account_session, studio_session):
        await db_async.refresh(db_session)
        assert db_session.identity_confirmed_at is None
        assert db_session.step_up_verified_at is None
    with pytest.raises(AppException) as refused:
        await account_security.require_confirmation(db_async, user, token)
    assert refused.value.status_code == 403


async def test_only_the_account_app_sees_the_full_security_answer(
    async_client, db_async, monkeypatch
):
    """#3673 item 1: any app other than the account app (or an unscoped session) gets
    the minimal answer, so an app later added to ``CONFIRM_IDENTITY_APPS`` cannot read
    sessions or addresses."""
    from src.auth import modern

    assert modern.gets_full_security_view(None)
    assert modern.gets_full_security_view("account")
    assert not modern.gets_full_security_view("bookings")
    assert not modern.gets_full_security_view("events")

    user = await make_user(db_async)
    _, headers = await _old_session(db_async, user)
    full = await async_client.get("/api/v1/auth/users/me/security", headers=headers)
    assert full.status_code == 200, full.text
    assert full.json()["sessions"]

    monkeypatch.setattr(modern, "token_app_claim", lambda _token: "events")
    minimal = await async_client.get("/api/v1/auth/users/me/security", headers=headers)
    assert minimal.status_code == 200, minimal.text
    assert minimal.json()["sessions"] == []
