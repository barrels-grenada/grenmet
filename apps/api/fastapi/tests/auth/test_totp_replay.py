"""Authenticator codes are single-use (#2917, ASVS 5.0 6.5.1)."""

from datetime import UTC, datetime, timedelta

import httpx
import pyotp
import pytest
from cryptography.fernet import Fernet
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service, totp
from src.auth.config import auth_settings
from src.auth.models import User
from src.database import async_session_factory
from tests.factories import make_user
from tests.totp_codes import wrong_authenticator_code

STEP = timedelta(seconds=30)


@pytest.fixture(autouse=True)
def encryption_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )


def _code(secret: str, at: datetime) -> str:
    return pyotp.TOTP(secret).at(at)


def test_a_code_matches_its_own_step_and_one_either_side() -> None:
    # Fixed, so the five codes around the moment are always different: with a random
    # secret a step outside the window can share its code with one inside it.
    secret = "A" * 32
    moment = datetime(2026, 12, 7, 12, 0, 15, tzinfo=UTC)
    current = pyotp.TOTP(secret).timecode(moment)
    for offset in (-1, 0, 1):
        code = _code(secret, moment + offset * STEP)
        assert totp.matching_step(secret=secret, code=code, now=moment) == (
            current + offset
        )
    for offset in (-2, 2):
        code = _code(secret, moment + offset * STEP)
        assert totp.matching_step(secret=secret, code=code, now=moment) is None
    assert totp.matching_step(secret=secret, code="", now=moment) is None
    assert totp.matching_step(secret=secret, code="٠٠٠٠٠٠", now=moment) is None
    assert totp.matching_step(secret="", code="123456", now=moment) is None


async def _user_with_authenticator(db: AsyncSession) -> tuple[object, str]:
    user = await make_user(db)
    secret = totp.generate_secret()
    user.totp_secret = totp.encrypt_secret(secret)
    user.totp_enabled = True
    db.add(user)
    await db.commit()
    return user, secret


async def _sign_in(client: httpx.AsyncClient, email: str, code: str) -> int:
    response = await client.post(
        "/api/v1/auth/sessions",
        json={"email": email, "password": "password123", "totp_code": code},
    )
    return response.status_code


async def test_the_same_code_signs_in_only_once(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user, secret = await _user_with_authenticator(db_async)
    now = datetime.now(UTC)
    code = _code(secret, now)
    assert await _sign_in(async_client, user.email, code) == 200
    assert await _sign_in(async_client, user.email, code) == 400
    # The next code is still accepted.
    assert await _sign_in(async_client, user.email, _code(secret, now + STEP)) == 200


async def test_an_older_code_is_refused_after_a_newer_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user, secret = await _user_with_authenticator(db_async)
    now = datetime.now(UTC)
    assert await _sign_in(async_client, user.email, _code(secret, now + STEP)) == 200
    assert await _sign_in(async_client, user.email, _code(secret, now)) == 400


async def test_accepting_a_code_records_its_step(db_async: AsyncSession) -> None:
    user, secret = await _user_with_authenticator(db_async)
    now = datetime.now(UTC)
    code = _code(secret, now)
    assert await totp.accept_code(db_async, user, code) is True
    assert user.totp_last_step == pyotp.TOTP(secret).timecode(now)
    assert await totp.accept_code(db_async, user, code) is False
    assert (
        await totp.accept_code(db_async, user, wrong_authenticator_code(secret))
        is False
    )


async def test_a_new_authenticator_starts_with_no_used_step(
    db_async: AsyncSession,
) -> None:
    user, secret = await _user_with_authenticator(db_async)
    assert await totp.accept_code(db_async, user, _code(secret, datetime.now(UTC)))
    assert user.totp_last_step is not None
    await service.disable_totp(session=db_async, user=user)
    await service.begin_totp_setup(session=db_async, user=user)
    assert user.totp_last_step is None


async def test_the_database_decides_not_the_loaded_user(
    db_async: AsyncSession,
) -> None:
    """A second request holding a stale copy of the user is still refused."""
    user, secret = await _user_with_authenticator(db_async)
    code = _code(secret, datetime.now(UTC))
    async with async_session_factory() as other:
        stale = await other.get(User, user.id)
        assert stale is not None
        assert stale.totp_last_step is None
        assert await totp.accept_code(db_async, user, code) is True
        await db_async.commit()
        assert await totp.accept_code(other, stale, code) is False
