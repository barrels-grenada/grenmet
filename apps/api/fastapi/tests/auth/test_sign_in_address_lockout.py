"""Password sign-in locks per (email, client address) and per account (issue #2342).

Five wrong passwords from one address lock that address for the account; ten from
anywhere (the old account-wide threshold) lock the account everywhere. An unknown email is treated exactly like a known one. Both keys run on an
in-memory fakeredis, so no Redis is needed; the per-route limiter is off.
"""

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

import httpx
import pytest
from fakeredis import FakeAsyncRedis
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import modern_service
from src.auth.config import AuthConfig, auth_settings
from src.auth.lockout import (
    factor_lockout,
    login_address_lockout,
    login_lockout,
)
from src.main import app
from src.rate_limit import limiter
from tests.factories import make_user

SESSIONS = "/api/v1/auth/sessions"
TOKEN = "/api/v1/auth/token"
PASSWORD = "password123"
WRONG = "wrong-password-1"
LOCKED = {"detail": "Account temporarily locked due to repeated failed logins"}


@pytest.fixture(autouse=True)
def in_memory_lockouts(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(limiter, "enabled", False)
    for lock in (login_lockout, login_address_lockout, factor_lockout):
        monkeypatch.setattr(lock, "_client", FakeAsyncRedis(decode_responses=True))
        monkeypatch.setattr(lock, "_enabled", True)


@asynccontextmanager
async def _from(address: str) -> AsyncGenerator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(app=app, client=(address, 50000))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield client


async def _session(address: str, email: str, password: str) -> httpx.Response:
    async with _from(address) as client:
        return await client.post(SESSIONS, json={"email": email, "password": password})


def test_policy_defaults() -> None:
    assert auth_settings.LOGIN_MAX_FAILED_ATTEMPTS == 5
    assert auth_settings.LOGIN_MAX_FAILED_ATTEMPTS_PER_ACCOUNT == 10
    assert auth_settings.LOGIN_FAILURE_WINDOW_SECONDS == 900
    assert auth_settings.LOGIN_LOCKOUT_SECONDS == 900
    assert login_address_lockout._max == 5
    assert login_lockout._max == 10


@pytest.mark.parametrize(
    "overrides",
    [
        {"LOGIN_MAX_FAILED_ATTEMPTS": 0},
        {"LOGIN_LOCKOUT_SECONDS": 0},
        {"LOGIN_FAILURE_WINDOW_SECONDS": -1},
        {"LOGIN_MAX_FAILED_ATTEMPTS": 6, "LOGIN_MAX_FAILED_ATTEMPTS_PER_ACCOUNT": 5},
    ],
)
def test_policy_validation_refuses_nonsense(overrides: dict[str, int]) -> None:
    with pytest.raises(ValidationError):
        AuthConfig.model_validate(overrides)


async def test_five_failures_lock_that_address_only(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    for _ in range(5):
        response = await _session("198.51.100.1", user.email, WRONG)
        assert response.status_code == 400
    locked = await _session("198.51.100.1", user.email, PASSWORD)
    assert locked.status_code == 429
    assert locked.json() == LOCKED
    # The owner, elsewhere, still signs in.
    assert (await _session("198.51.100.2", user.email, PASSWORD)).status_code == 200


async def test_four_failures_do_not_lock(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    for _ in range(4):
        await _session("198.51.100.3", user.email, WRONG)
    assert (await _session("198.51.100.3", user.email, PASSWORD)).status_code == 200


async def test_ten_failures_from_many_addresses_lock_the_account(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    for n in range(10):
        # Four per address: never enough to lock any one address.
        response = await _session(f"203.0.113.{n // 4}", user.email, WRONG)
        assert response.status_code == 400
    locked = await _session("203.0.113.200", user.email, PASSWORD)
    assert locked.status_code == 429
    assert locked.json() == LOCKED


async def test_nine_failures_from_many_addresses_do_not_lock(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    for n in range(9):
        await _session(f"203.0.113.{100 + n // 4}", user.email, WRONG)
    assert (await _session("203.0.113.201", user.email, PASSWORD)).status_code == 200


async def test_the_sign_in_address_ignores_a_claimed_visitor(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A web host's X-Visitor-IP never picks the sign-in lock key."""
    from src.config import settings

    secret = "s" * 40
    monkeypatch.setattr(settings, "TRUSTED_WEB_SECRET", secret)
    user = await make_user(db_async)
    async with _from("198.51.100.40") as client:
        for n in range(5):
            response = await client.post(
                SESSIONS,
                json={"email": user.email, "password": WRONG},
                headers={"X-Visitor-IP": f"192.0.2.{n}", "X-Visitor-Secret": secret},
            )
            assert response.status_code == 400
        locked = await client.post(
            SESSIONS, json={"email": user.email, "password": PASSWORD}
        )
    assert locked.json() == LOCKED


async def test_success_clears_the_address_count(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    for _ in range(4):
        await _session("198.51.100.4", user.email, WRONG)
    assert (await _session("198.51.100.4", user.email, PASSWORD)).status_code == 200
    for _ in range(4):
        await _session("198.51.100.4", user.email, WRONG)
    assert (await _session("198.51.100.4", user.email, PASSWORD)).status_code == 200


async def test_unknown_email_behaves_like_a_known_one(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    unknown = "nobody-2342@example.com"
    for _ in range(6):
        known_reply = await _session("198.51.100.5", user.email, WRONG)
        unknown_reply = await _session("198.51.100.5", unknown, WRONG)
        assert known_reply.status_code == unknown_reply.status_code
        assert known_reply.json() == unknown_reply.json()
    assert known_reply.status_code == 429
    assert unknown_reply.json() == LOCKED


async def test_the_lock_expires_on_its_own(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    for _ in range(5):
        await _session("198.51.100.6", user.email, WRONG)
    client = login_address_lockout._client
    assert client is not None
    key = login_address_lockout._lock_key(f"{user.email}|198.51.100.6")
    ttl = await client.ttl(key)
    assert 0 < ttl <= auth_settings.LOGIN_LOCKOUT_SECONDS


async def test_legacy_token_route_uses_the_same_locks(db_async: AsyncSession) -> None:
    user = await make_user(db_async)

    async def token(address: str, password: str) -> httpx.Response:
        async with _from(address) as client:
            return await client.post(
                TOKEN, data={"username": user.email, "password": password}
            )

    for _ in range(5):
        assert (await token("198.51.100.7", WRONG)).status_code == 400
    assert (await token("198.51.100.7", PASSWORD)).status_code == 429
    assert (await token("198.51.100.8", PASSWORD)).status_code == 200


async def test_app_password_sign_in_uses_the_same_locks(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.auth import app_service

    user = await make_user(db_async)
    seen: list[str] = []
    real = app_service.record_sign_in_failure

    async def spy(email: str, address: str) -> None:
        seen.append(address)
        await real(email, address)

    monkeypatch.setattr(app_service, "record_sign_in_failure", spy)
    async with _from("198.51.100.9") as client:
        for _ in range(5):
            response = await client.post(
                "/api/v1/auth/apps/events/login",
                json={"email": user.email, "password": WRONG},
            )
            assert response.status_code == 400
        locked = await client.post(
            "/api/v1/auth/apps/events/login",
            json={"email": user.email, "password": PASSWORD},
        )
    assert locked.status_code == 429
    assert seen == ["198.51.100.9"] * 5


async def test_a_password_reset_clears_the_sign_in_lock_and_not_the_factor_lock(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    for _ in range(10):
        await login_lockout.record_failure(user.email)
        await login_address_lockout.record_failure(f"{user.email}|10.0.0.1")
        await factor_lockout.record_failure(str(user.id))
    assert (await _session("10.0.0.1", user.email, PASSWORD)).json() == LOCKED
    token = await modern_service.issue(
        db_async,
        "password-reset",
        user_id=user.id,
        data={"email": user.email},
        minutes=60,
    )
    await db_async.commit()
    new = "a-fresh-unlisted-phrase-7"

    async with _from("10.0.0.1") as client:
        reset = await client.post(
            "/api/v1/auth/password/reset", json={"token": token, "new_password": new}
        )

    assert reset.status_code == 200
    assert (await _session("10.0.0.1", user.email, new)).status_code == 200
    assert await factor_lockout.is_locked(str(user.id))
