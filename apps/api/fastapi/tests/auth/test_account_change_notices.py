"""The account holder is told of password, two-step and recovery-code changes (#2918).

Each notice is queued in the outbox in the same transaction as the change, to the
address on file, and never for a refused attempt.
"""

import time
import uuid

import pyotp
import pytest
from cryptography.fernet import Fernet
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import account_notices, account_security, modern_service, service
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.schemas import UserUpdate
from src.exceptions import AppException
from src.notifications.models import OutboundEmail
from tests.factories import make_user
from tests.totp_codes import wrong_authenticator_code

CHANGE = account_notices.Change
SUBJECTS = account_notices.SUBJECTS


@pytest.fixture(autouse=True)
def encryption_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )
    monkeypatch.setattr(
        auth_settings, "ACCOUNT_APP_URL", "https://account.example.test"
    )


async def _mail_to(db: AsyncSession, address: str) -> list[OutboundEmail]:
    return list(
        (
            await db.scalars(
                select(OutboundEmail).where(OutboundEmail.to_email == address)
            )
        ).all()
    )


async def _subjects(db: AsyncSession, address: str) -> list[str]:
    return [row.subject for row in await _mail_to(db, address)]


def _enrol(user: User, secret: str) -> None:
    user.totp_secret = secret
    user.totp_enabled = True


async def test_signed_in_password_change_sends_a_notice(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    await service.update_password(
        session=db_async,
        user=user,
        current_password="password123",
        new_password="a-brand-new-password-1",
    )
    assert await _subjects(db_async, user.email) == [SUBJECTS[CHANGE.PASSWORD_CHANGED]]


async def test_refused_password_change_sends_nothing(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    with pytest.raises(AppException):
        await service.update_password(
            session=db_async,
            user=user,
            current_password="not-the-password",
            new_password="a-brand-new-password-1",
        )
    assert await _mail_to(db_async, user.email) == []


async def test_password_reset_sends_a_notice(async_client, db_async) -> None:
    user = await make_user(db_async)
    token = await modern_service.issue(
        db_async, "password-reset", user_id=user.id, data={"email": user.email}
    )
    await db_async.commit()
    body = {"token": token, "new_password": "a-brand-new-password-1"}
    assert (
        await async_client.post("/api/v1/auth/password/reset", json=body)
    ).status_code == 200
    assert await _subjects(db_async, user.email) == [SUBJECTS[CHANGE.PASSWORD_CHANGED]]
    # A replayed link changes nothing and tells nobody again.
    assert (
        await async_client.post("/api/v1/auth/password/reset", json=body)
    ).status_code == 400
    assert len(await _mail_to(db_async, user.email)) == 1


async def test_password_setup_link_sends_a_notice(async_client, db_async) -> None:
    user = await make_user(db_async)
    token = await modern_service.issue(
        db_async, "email", user_id=user.id, data={"email": user.email}
    )
    await db_async.commit()
    response = await async_client.post(
        "/api/v1/auth/password/setup/confirm",
        json={"token": token, "new_password": "a-brand-new-password-1"},
    )
    assert response.status_code == 200
    assert await _subjects(db_async, user.email) == [SUBJECTS[CHANGE.PASSWORD_CHANGED]]


async def test_administrator_password_change_sends_a_notice(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    await service.update_user(
        session=db_async,
        db_user=user,
        user_in=UserUpdate(password="a-brand-new-password-1"),
    )
    assert await _subjects(db_async, user.email) == [SUBJECTS[CHANGE.PASSWORD_CHANGED]]


async def test_administrator_edit_without_password_sends_nothing(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    await service.update_user(
        session=db_async, db_user=user, user_in=UserUpdate(first_name="Renamed")
    )
    assert await _mail_to(db_async, user.email) == []


async def test_turning_two_step_on_and_off_sends_notices(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    secret = await service.begin_totp_setup(session=db_async, user=user)

    wrong = wrong_authenticator_code(secret)
    assert await service.activate_totp(session=db_async, user=user, code=wrong) is False
    assert await _mail_to(db_async, user.email) == []

    code = pyotp.TOTP(secret).now()
    assert await service.activate_totp(session=db_async, user=user, code=code) is True
    assert await _subjects(db_async, user.email) == [SUBJECTS[CHANGE.TWO_STEP_ON]]

    # Activating again while two-step is already on is refused: it would replace the
    # recovery codes without the password (ADR-0059 rule 3) and send no notice.
    hashes = list(user.mfa_recovery_hashes or [])
    later = pyotp.TOTP(secret).at(time.time() + 30)
    with pytest.raises(AppException) as refused:
        await service.activate_totp(session=db_async, user=user, code=later)
    assert refused.value.status_code == 409
    await db_async.refresh(user)
    assert list(user.mfa_recovery_hashes or []) == hashes
    assert await _subjects(db_async, user.email) == [SUBJECTS[CHANGE.TWO_STEP_ON]]

    await service.disable_totp(session=db_async, user=user)
    assert sorted(await _subjects(db_async, user.email)) == sorted(
        [SUBJECTS[CHANGE.TWO_STEP_ON], SUBJECTS[CHANGE.TWO_STEP_OFF]]
    )


async def test_refused_two_step_disable_sends_nothing(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    _enrol(user, pyotp.random_base32())
    db_async.add(user)
    await db_async.commit()
    with pytest.raises(AppException):
        await service.verify_disable_proof(
            session=db_async, user=user, password="wrong-password-1", code="000000"
        )
    assert await _mail_to(db_async, user.email) == []


async def test_recovery_code_replacement_sends_a_notice(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    secret = pyotp.random_base32()
    _enrol(user, secret)
    db_async.add(user)
    await db_async.commit()

    with pytest.raises(AppException):
        await account_security.new_recovery_codes(
            db_async, user, "password123", wrong_authenticator_code(secret)
        )
    assert await _mail_to(db_async, user.email) == []

    await account_security.new_recovery_codes(
        db_async, user, "password123", pyotp.TOTP(secret).now()
    )
    assert await _subjects(db_async, user.email) == [SUBJECTS[CHANGE.RECOVERY_CODES]]


async def test_the_notice_points_at_the_security_page_and_holds_no_secret(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    await service.update_password(
        session=db_async,
        user=user,
        current_password="password123",
        new_password="a-brand-new-password-1",
    )
    (row,) = await _mail_to(db_async, user.email)
    props = row.props
    assert props["primary"]["url"] == "https://account.example.test/security"
    text = repr(props)
    assert "a-brand-new-password-1" not in text
    assert "password123" not in text
    assert "not you" in text


def test_the_notice_has_no_button_when_the_account_url_is_unusable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(auth_settings, "ACCOUNT_APP_URL", "")
    assert account_notices.card(CHANGE.TWO_STEP_OFF).primary is None
    monkeypatch.setattr(auth_settings, "ACCOUNT_APP_URL", "javascript:alert(1)")
    assert account_notices.security_url() is None
    # A malformed host must drop the button, not break the password change.
    monkeypatch.setattr(auth_settings, "ACCOUNT_APP_URL", "https://[")
    assert account_notices.security_url() is None


async def test_admin_activation_link_sends_a_notice(db_async: AsyncSession) -> None:
    from src.auth import onboarding
    from src.auth.onboarding_schemas import ActivationConfirm

    user = await make_user(db_async, verified=False)
    admin = await make_user(db_async, superuser=True)
    link = await onboarding.issue_activation(db_async, admin, user.id, True)
    token = link.activation_url.split("token=", 1)[1]
    await onboarding.confirm_activation(
        db_async, ActivationConfirm(token=token, new_password="New-password-123!")
    )
    assert await _subjects(db_async, user.email) == [SUBJECTS[CHANGE.PASSWORD_CHANGED]]


async def test_first_password_says_set_not_changed(db_async: AsyncSession) -> None:
    from src.auth import onboarding
    from src.auth.onboarding_schemas import ActivationConfirm

    user = await make_user(db_async, verified=False)
    user.password_setup_pending = True
    db_async.add(user)
    await db_async.commit()
    admin = await make_user(db_async, superuser=True)
    link = await onboarding.issue_activation(db_async, admin, user.id, True)
    token = link.activation_url.split("token=", 1)[1]
    await onboarding.confirm_activation(
        db_async, ActivationConfirm(token=token, new_password="New-password-123!")
    )
    assert await _subjects(db_async, user.email) == [SUBJECTS[CHANGE.PASSWORD_SET]]


async def test_first_password_from_setup_link_says_set(async_client, db_async) -> None:
    user = await make_user(db_async)
    user.password_setup_pending = True
    db_async.add(user)
    token = await modern_service.issue(
        db_async, "email", user_id=user.id, data={"email": user.email}
    )
    await db_async.commit()
    response = await async_client.post(
        "/api/v1/auth/password/setup/confirm",
        json={"token": token, "new_password": "a-brand-new-password-1"},
    )
    assert response.status_code == 200
    assert await _subjects(db_async, user.email) == [SUBJECTS[CHANGE.PASSWORD_SET]]


async def test_privileged_two_step_on_sends_only_the_authenticator_alert(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.auth import devices

    alerts: list[str] = []
    monkeypatch.setattr(
        devices,
        "schedule_authenticator_added_alert",
        lambda *, email_to, **_ids: alerts.append(email_to),
    )
    from src.auth import app_service

    monkeypatch.setattr(app_service, "new_code", lambda: "424242")
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    user = await make_user(db_async, superuser=True)
    secret = await service.begin_totp_setup(session=db_async, user=user)
    ok = await service.activate_totp(
        session=db_async,
        user=user,
        code=pyotp.TOTP(secret).now(),
        email_code="424242",
    )
    assert ok is True
    assert alerts == [user.email]
    assert await _mail_to(db_async, user.email) == []


async def test_administrator_email_and_password_change_notifies_previous_address(
    db_async: AsyncSession,
) -> None:
    from tests.utils.utils import random_email

    user = await make_user(db_async)
    old = user.email
    new = random_email()
    await service.update_user(
        session=db_async,
        db_user=user,
        user_in=UserUpdate(email=new, password="a-brand-new-password-1"),
    )
    assert await _subjects(db_async, old) == [SUBJECTS[CHANGE.PASSWORD_CHANGED]]
    assert await _mail_to(db_async, new) == []


async def test_activation_uses_sign_in_time_of_a_refreshed_session(
    db_async: AsyncSession,
) -> None:
    from datetime import timedelta

    from src.auth.models import Session as AuthSession
    from src.auth.totp_enrolment import _fresh_session
    from src.utils.datetime import utc_now

    user = await make_user(db_async)
    now = utc_now()
    refreshed = AuthSession(
        user_id=user.id,
        session_token=str(uuid.uuid4()),
        expires_at=now + timedelta(hours=1),
        created_at=now,
        signed_in_at=now - timedelta(minutes=30),
    )
    recent = AuthSession(
        user_id=user.id,
        session_token=str(uuid.uuid4()),
        expires_at=now + timedelta(hours=1),
        created_at=now - timedelta(minutes=30),
        signed_in_at=now,
    )
    db_async.add_all([refreshed, recent])
    await db_async.commit()
    assert await _fresh_session(db_async, user, refreshed.id) is None
    assert await _fresh_session(db_async, user, recent.id) is not None


def test_the_passkey_added_notice_asks_for_removal_and_sign_out() -> None:
    """Removing a passkey leaves open sessions alive and a password change leaves the
    passkey, so the notice must ask for both."""
    paragraphs = " ".join(account_notices.card(CHANGE.PASSKEY_ADDED).paragraphs)
    assert "remove the passkey" in paragraphs
    assert "sign out your other sessions" in paragraphs
    assert "change it" in paragraphs
    other = " ".join(account_notices.card(CHANGE.PASSWORD_CHANGED).paragraphs)
    assert "change your password" in other
