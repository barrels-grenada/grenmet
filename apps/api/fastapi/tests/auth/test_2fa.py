"""Two-factor authentication tests: TOTP helpers, enrollment service, login enforcement."""

import base64

import httpx
import pyotp
import pytest
from cryptography.fernet import Fernet
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service, totp
from src.auth.config import auth_settings
from src.auth.totp import generate_secret, matching_step
from tests.factories import make_user
from tests.totp_codes import wrong_authenticator_code


@pytest.fixture(autouse=True)
def encryption_key(monkeypatch):
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )


def test_matching_step_accepts_valid_and_rejects_invalid() -> None:
    secret = generate_secret()
    assert matching_step(secret=secret, code=pyotp.TOTP(secret).now()) is not None
    assert matching_step(secret=secret, code=wrong_authenticator_code(secret)) is None
    assert matching_step(secret=secret, code="") is None
    assert matching_step(secret="", code="123456") is None


def test_a_secret_pyotp_refuses_fails_closed_and_is_logged(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """pyotp 2.12 refuses secrets under 112 bits. Such a stored secret must fail the
    check and say so in the log (without the secret), never fail silently."""
    short = "JBSWY3DPEHPK3PXP"  # 80 bits: the classic example secret
    with caplog.at_level("ERROR", logger="src.auth.totp"):
        assert matching_step(secret=short, code="123456") is None
    assert "re-enrolment needed" in caplog.text
    assert short not in caplog.text


def test_a_short_secret_is_refused_before_pyotp_is_called(
    caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Our own 112-bit floor holds even when pyotp (2.12.4+, 80-bit minimum) would
    accept the secret: the check fires first and pyotp is never reached."""
    short = "JBSWY3DPEHPK3PXP"  # 80 bits

    def _fail(*_a: object, **_k: object) -> None:
        raise AssertionError("pyotp must not be reached for a short secret")

    monkeypatch.setattr(totp.pyotp, "TOTP", _fail)
    with caplog.at_level("ERROR", logger="src.auth.totp"):
        assert matching_step(secret=short, code="123456") is None
    assert "re-enrolment needed" in caplog.text
    assert short not in caplog.text


def test_a_secret_of_exactly_112_bits_is_accepted() -> None:
    secret = base64.b32encode(b"\x01" * 14).decode()
    code = pyotp.TOTP(secret).now()
    assert matching_step(secret=secret, code=code) is not None


def test_generated_secrets_are_long_enough_for_pyotp() -> None:
    secret = generate_secret()
    assert len(base64.b32decode(secret)) >= 20  # 160 bits
    pyotp.TOTP(secret)


async def test_enrollment_flow(db_async: AsyncSession) -> None:
    user = await make_user(db_async)

    secret = await service.begin_totp_setup(session=db_async, user=user)
    assert user.totp_secret != secret
    assert totp.is_encrypted(user.totp_secret)
    assert totp.decrypt_secret(user.totp_secret) == secret
    assert user.totp_enabled is False

    # Wrong code does not activate.
    wrong = wrong_authenticator_code(secret)
    assert await service.activate_totp(session=db_async, user=user, code=wrong) is False
    assert user.totp_enabled is False

    # Correct code activates.
    code = pyotp.TOTP(secret).now()
    assert await service.activate_totp(session=db_async, user=user, code=code) is True
    assert user.totp_enabled is True

    await service.disable_totp(session=db_async, user=user)
    assert user.totp_enabled is False
    assert user.totp_secret is None


async def test_login_requires_totp_when_enabled(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    secret = pyotp.random_base32()
    user.totp_secret = secret
    user.totp_enabled = True
    db_async.add(user)
    await db_async.commit()

    no_code = await async_client.post(
        "/api/v1/auth/sessions",
        json={"email": user.email, "password": "password123"},
    )
    assert no_code.status_code == 400

    with_code = await async_client.post(
        "/api/v1/auth/sessions",
        json={
            "email": user.email,
            "password": "password123",
            "totp_code": pyotp.TOTP(secret).now(),
        },
    )
    assert with_code.status_code == 200
