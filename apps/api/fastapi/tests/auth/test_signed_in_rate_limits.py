"""Signed-in routes that check a password or code, or send mail, are rate limited.

Each limit counts the signed-in account (``rate_limit.account_address``), so one
person's attempts never use up another's. The numbers match the routes beside them:
codes 10 a minute (email-code verify), password or mail 5 a minute (recover and
reset password, recovery-code replacement, email-code start).
"""

from datetime import timedelta

import httpx
import pyotp
import pytest
from cryptography.fernet import Fernet
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import totp
from src.auth.config import auth_settings
from src.auth.lockout import factor_lockout, login_address_lockout, login_lockout
from src.auth.models import User
from src.auth.utils import create_access_token
from src.rate_limit import limiter
from tests.factories import make_user
from tests.totp_codes import wrong_authenticator_code

# These tests are about what a change checks once allowed; the freshness gate has
# its own tests in test_confirm_before_sensitive_changes.py (#3083).
pytestmark = pytest.mark.usefixtures("skip_freshness_gate")

TWOFA = "/api/v1/auth/users/me/security/2fa"
PASSWORD = "/api/v1/auth/users/me/password"
WRONG_PASSWORD = "wrong-password-1"


@pytest.fixture(autouse=True)
def limits_on(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(limiter, "enabled", True)
    # Only the route limits are under test. The wrong-proof lockouts (5 since #2342)
    # would answer first; tests/auth/test_signed_in_lockout.py covers them.
    for lock in (login_lockout, login_address_lockout, factor_lockout):
        monkeypatch.setattr(lock, "_enabled", False)
    monkeypatch.setattr(
        auth_settings,
        "AUTH_TOTP_ENCRYPTION_KEYS",
        [Fernet.generate_key().decode()],
    )


def _headers(user: User) -> dict[str, str]:
    return {
        "Authorization": "Bearer " + create_access_token(user.id, timedelta(minutes=5))
    }


async def _with_authenticator(db: AsyncSession) -> tuple[User, str]:
    user = await make_user(db)
    secret = pyotp.random_base32()
    user.totp_secret = totp.encrypt_secret(secret)
    user.totp_enabled = True
    db.add(user)
    await db.commit()
    return user, secret


async def test_setup_is_limited_per_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    statuses = [
        (await async_client.post(f"{TWOFA}/setup", headers=_headers(user))).status_code
        for _ in range(6)
    ]
    assert statuses[:5] == [200] * 5
    assert statuses[5] == 429


async def test_activate_is_limited_per_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    secret = pyotp.random_base32()
    user.totp_secret = totp.encrypt_secret(secret)
    db_async.add(user)
    await db_async.commit()
    wrong = wrong_authenticator_code(secret)
    statuses = [
        (
            await async_client.post(
                f"{TWOFA}/activate", headers=_headers(user), json={"code": wrong}
            )
        ).status_code
        for _ in range(11)
    ]
    assert statuses[:10] == [400] * 10
    assert statuses[10] == 429


async def test_disable_is_limited_per_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user, _ = await _with_authenticator(db_async)
    body = {"password": WRONG_PASSWORD, "code": "000000"}
    statuses = [
        (
            await async_client.post(
                f"{TWOFA}/disable", headers=_headers(user), json=body
            )
        ).status_code
        for _ in range(6)
    ]
    assert statuses[:5] == [400] * 5
    assert statuses[5] == 429


async def test_disable_limit_does_not_block_another_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    alice, _ = await _with_authenticator(db_async)
    bob, _ = await _with_authenticator(db_async)
    body = {"password": WRONG_PASSWORD, "code": "000000"}
    for _ in range(5):
        await async_client.post(f"{TWOFA}/disable", headers=_headers(alice), json=body)
    assert (
        await async_client.post(f"{TWOFA}/disable", headers=_headers(alice), json=body)
    ).status_code == 429
    # Both accounts reach the connecting address through the same test client.
    bob_response = await async_client.post(
        f"{TWOFA}/disable", headers=_headers(bob), json=body
    )
    assert bob_response.status_code == 400


async def test_password_change_is_limited_per_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    body = {
        "current_password": WRONG_PASSWORD,
        "new_password": "a-brand-new-password-1",
    }
    statuses = [
        (
            await async_client.patch(PASSWORD, headers=_headers(user), json=body)
        ).status_code
        for _ in range(6)
    ]
    assert statuses[:5] == [400] * 5
    assert statuses[5] == 429


async def test_recovery_codes_are_limited_per_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    alice, _ = await _with_authenticator(db_async)
    bob, _ = await _with_authenticator(db_async)
    body = {"password": WRONG_PASSWORD, "code": "000000"}
    recovery = "/api/v1/auth/users/me/security/recovery-codes"
    statuses = [
        (
            await async_client.post(recovery, headers=_headers(alice), json=body)
        ).status_code
        for _ in range(6)
    ]
    # Five attempts reach the route; the sixth is refused by the limit. A login
    # lockout (also 429) may answer earlier, so only the last status is pinned.
    assert statuses[-1] == 429
    # Bob shares the web host's connecting address with alice but has his own bucket.
    bob_response = await async_client.post(recovery, headers=_headers(bob), json=body)
    assert bob_response.status_code != 429
