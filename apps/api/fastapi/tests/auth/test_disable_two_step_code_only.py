"""Turning off two-step for an account that signs in only with email codes (#3080).

Such an account has no password to type. It proves itself with a fresh code emailed
to its address, together with an authenticator or recovery code. An account that has
a password keeps the password proof, and a code cannot stand in for it.
"""

import secrets
from datetime import timedelta

import httpx
import pyotp
import pytest
from cryptography.fernet import Fernet
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import app_service, service
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.utils import create_access_token, get_password_hash_async
from src.exceptions import AppException
from tests.factories import make_user
from tests.totp_codes import wrong_authenticator_code

# These tests are about what a change checks once allowed; the freshness gate has
# its own tests in test_confirm_before_sensitive_changes.py (#3083).
pytestmark = pytest.mark.usefixtures("skip_freshness_gate")

DISABLE = "/api/v1/auth/users/me/security/2fa/disable"
SEND_CODE = "/api/v1/auth/users/me/security/2fa/code"


@pytest.fixture(autouse=True)
def encryption_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )


@pytest.fixture
def sent_codes(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str]]:
    sent: list[tuple[str, str]] = []

    def capture(*, email: str, code: str, **_options: str) -> None:
        sent.append((email, code))

    monkeypatch.setattr(app_service, "_schedule_code_email", capture)
    return sent


async def _enrol(user: User, db: AsyncSession) -> str:
    secret = pyotp.random_base32()
    user.totp_secret = secret
    user.totp_enabled = True
    db.add(user)
    await db.commit()
    return secret


async def make_code_only_user(db: AsyncSession) -> tuple[User, str]:
    user = await make_user(db)
    user.hashed_password = await get_password_hash_async(secrets.token_urlsafe(32))
    user.password_setup_pending = True
    return user, await _enrol(user, db)


def _headers(user: User) -> dict[str, str]:
    token = create_access_token(user.id, timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


async def test_code_only_account_turns_off_with_emailed_and_authenticator_code(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sent_codes: list[tuple[str, str]],
) -> None:
    user, secret = await make_code_only_user(db_async)
    sent = await async_client.post(SEND_CODE, headers=_headers(user))
    assert sent.status_code == 200
    assert [email for email, _ in sent_codes] == [user.email]

    response = await async_client.post(
        DISABLE,
        headers=_headers(user),
        json={"email_code": sent_codes[0][1], "code": pyotp.TOTP(secret).now()},
    )

    assert response.status_code == 200
    assert response.json() == {"enabled": False}
    await db_async.refresh(user)
    assert user.totp_enabled is False


async def test_code_only_account_cannot_turn_off_without_the_emailed_code(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user, secret = await make_code_only_user(db_async)
    response = await async_client.post(
        DISABLE, headers=_headers(user), json={"code": pyotp.TOTP(secret).now()}
    )
    assert response.status_code == 400
    await db_async.refresh(user)
    assert user.totp_enabled is True


async def test_a_wrong_emailed_code_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sent_codes: list[tuple[str, str]],
) -> None:
    user, secret = await make_code_only_user(db_async)
    await async_client.post(SEND_CODE, headers=_headers(user))
    wrong = "000000" if sent_codes[0][1] != "000000" else "111111"
    response = await async_client.post(
        DISABLE,
        headers=_headers(user),
        json={"email_code": wrong, "code": pyotp.TOTP(secret).now()},
    )
    assert response.status_code == 400
    await db_async.refresh(user)
    assert user.totp_enabled is True


async def test_the_emailed_code_alone_is_not_enough(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sent_codes: list[tuple[str, str]],
) -> None:
    user, secret = await make_code_only_user(db_async)
    await async_client.post(SEND_CODE, headers=_headers(user))
    response = await async_client.post(
        DISABLE,
        headers=_headers(user),
        json={"email_code": sent_codes[0][1], "code": wrong_authenticator_code(secret)},
    )
    assert response.status_code == 400
    await db_async.refresh(user)
    assert user.totp_enabled is True


async def test_the_emailed_code_works_once(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sent_codes: list[tuple[str, str]],
) -> None:
    user, secret = await make_code_only_user(db_async)
    await async_client.post(SEND_CODE, headers=_headers(user))
    code = sent_codes[0][1]
    await async_client.post(
        DISABLE,
        headers=_headers(user),
        json={"email_code": code, "code": pyotp.TOTP(secret).now()},
    )
    await _enrol(user, db_async)
    replay = await async_client.post(
        DISABLE,
        headers=_headers(user),
        json={"email_code": code, "code": pyotp.TOTP(secret).at(0)},
    )
    assert replay.status_code == 400


async def test_a_wrong_authenticator_code_keeps_the_emailed_code_usable(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sent_codes: list[tuple[str, str]],
) -> None:
    user, secret = await make_code_only_user(db_async)
    await async_client.post(SEND_CODE, headers=_headers(user))
    code = sent_codes[0][1]
    refused = await async_client.post(
        DISABLE,
        headers=_headers(user),
        json={"email_code": code, "code": wrong_authenticator_code(secret)},
    )
    assert refused.status_code == 400
    accepted = await async_client.post(
        DISABLE,
        headers=_headers(user),
        json={"email_code": code, "code": pyotp.TOTP(secret).now()},
    )
    assert accepted.status_code == 200


async def test_password_account_cannot_use_an_emailed_code_instead(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    secret = await _enrol(user, db_async)
    refused_send = await async_client.post(SEND_CODE, headers=_headers(user))
    assert refused_send.status_code == 400
    response = await async_client.post(
        DISABLE,
        headers=_headers(user),
        json={"email_code": "123456", "code": pyotp.TOTP(secret).now()},
    )
    assert response.status_code == 400
    await db_async.refresh(user)
    assert user.totp_enabled is True


async def test_password_account_still_turns_off_with_its_password(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    secret = await _enrol(user, db_async)
    response = await async_client.post(
        DISABLE,
        headers=_headers(user),
        json={"password": "password123", "code": pyotp.TOTP(secret).now()},
    )
    assert response.status_code == 200


async def test_service_refuses_a_code_only_account_with_no_proof(
    db_async: AsyncSession,
) -> None:
    user, secret = await make_code_only_user(db_async)
    with pytest.raises(AppException) as error:
        await service.verify_disable_proof(
            session=db_async,
            user=user,
            password=None,
            code=pyotp.TOTP(secret).now(),
        )
    assert error.value.status_code == 400
