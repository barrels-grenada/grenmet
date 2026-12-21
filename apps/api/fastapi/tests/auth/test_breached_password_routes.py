"""The routes that take a new password refuse a breached one before anything changes (#2422).

The range API is mocked and answers for whatever password is asked about, so the
test does not depend on a real breach list. A clean password is answered with an
empty range (not listed).

Covered: password change, admin create, admin update, password reset, and the
set-password link confirm. Not covered by a route test: the email-verification link
(``modern_service.email_confirm``) and the activation link's own branch, which share
the same one-line check and the same ordering rule.
"""

import asyncio
import hashlib
import uuid
from collections.abc import Callable
from datetime import timedelta

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import breached_passwords, modern_service
from src.auth.config import auth_settings
from src.auth.utils import create_access_token, verify_password
from tests.factories import make_user

# These tests are about what a change checks once allowed; the freshness gate has
# its own tests in test_confirm_before_sensitive_changes.py (#3083).
pytestmark = pytest.mark.usefixtures("skip_freshness_gate")

type Handler = Callable[[httpx.Request], httpx.Response]

PASSWORD_ROUTE = "/api/v1/auth/users/me/password"
CREATE_ROUTE = "/api/v1/auth/users"
RESET_ROUTE = "/api/v1/auth/password/reset"
SETUP_CONFIRM_ROUTE = "/api/v1/auth/password/setup/confirm"
TOKEN_ROUTE = "/api/v1/auth/token"
CURRENT = "password123"
BREACHED = "breached-passphrase-2026"
CLEAN = "a-fresh-unlisted-phrase-7"


def _digest(password: str) -> str:
    return (
        hashlib.sha1(password.encode("utf-8"), usedforsecurity=False)
        .hexdigest()
        .upper()
    )


def _listing_handler(calls: list[httpx.Request] | None = None) -> Handler:
    """A range answer that lists BREACHED only; records each request in ``calls``."""
    breached = _digest(BREACHED)

    def handler(request: httpx.Request) -> httpx.Response:
        if calls is not None:
            calls.append(request)
        prefix = request.url.path.rsplit("/", 1)[-1]
        if prefix == breached[:5]:
            return httpx.Response(200, text=f"{breached[5:]}:12\r\nFFFFFF:0\r\n")
        return httpx.Response(200, text="")

    return handler


class _SlowTransport(httpx.AsyncBaseTransport):
    async def handle_async_request(self, _request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(5)  # sleep-ok: stub that hangs
        return httpx.Response(200, text="")


@pytest.fixture
def breach_check(monkeypatch: pytest.MonkeyPatch) -> None:
    """The check is on, and the range API lists BREACHED only."""
    monkeypatch.setattr(auth_settings, "BREACH_CHECK_ENABLED", True)
    monkeypatch.setattr(
        breached_passwords, "_transport", httpx.MockTransport(_listing_handler())
    )


@pytest.fixture
def recorded_check(
    monkeypatch: pytest.MonkeyPatch,
) -> list[httpx.Request]:
    """The check is on; every outbound request is recorded and returned as the list."""
    calls: list[httpx.Request] = []
    monkeypatch.setattr(auth_settings, "BREACH_CHECK_ENABLED", True)
    monkeypatch.setattr(
        breached_passwords,
        "_transport",
        httpx.MockTransport(_listing_handler(calls)),
    )
    return calls


def _headers(user_id: uuid.UUID) -> dict[str, str]:
    return {
        "Authorization": "Bearer " + create_access_token(user_id, timedelta(minutes=5))
    }


@pytest.mark.usefixtures("breach_check")
async def test_password_change_refuses_a_breached_password(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async, password=CURRENT)
    before = user.hashed_password
    response = await async_client.patch(
        PASSWORD_ROUTE,
        headers=_headers(user.id),
        json={"current_password": CURRENT, "new_password": BREACHED},
    )
    assert response.status_code == 400, response.text
    assert "data breach" in response.json()["detail"]
    await db_async.refresh(user)
    assert user.hashed_password == before


@pytest.mark.usefixtures("breach_check")
async def test_password_change_accepts_an_unlisted_password(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async, password=CURRENT)
    response = await async_client.patch(
        PASSWORD_ROUTE,
        headers=_headers(user.id),
        json={"current_password": CURRENT, "new_password": CLEAN},
    )
    assert response.status_code == 200, response.text
    await db_async.refresh(user)
    assert verify_password(CLEAN, user.hashed_password)


@pytest.mark.usefixtures("breach_check", "db_async")
async def test_admin_created_account_refuses_a_breached_password(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    response = await async_client.post(
        CREATE_ROUTE,
        headers=superuser_token_headers_async,
        json={
            "email": f"breach-{uuid.uuid4().hex[:8]}@example.com",
            "username": f"breach_{uuid.uuid4().hex[:8]}",
            "password": BREACHED,
            "first_name": "Test",
            "last_name": "User",
            "is_superuser": False,
        },
    )
    assert response.status_code == 400, response.text
    assert "data breach" in response.json()["detail"]


@pytest.mark.usefixtures("breach_check")
async def test_admin_password_set_refuses_a_breached_password(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
) -> None:
    target = await make_user(db_async, password=CURRENT)
    before = target.hashed_password
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        headers=superuser_token_headers_async,
        json={"password": BREACHED},
    )
    assert response.status_code == 400, response.text
    assert "data breach" in response.json()["detail"]
    await db_async.refresh(target)
    assert target.hashed_password == before


@pytest.mark.usefixtures("breach_check")
async def test_admin_password_set_accepts_an_unlisted_password(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
) -> None:
    target = await make_user(db_async, password=CURRENT)
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        headers=superuser_token_headers_async,
        json={"password": CLEAN},
    )
    assert response.status_code == 200, response.text
    await db_async.refresh(target)
    assert verify_password(CLEAN, target.hashed_password)


@pytest.mark.usefixtures("db_async")
async def test_reset_with_a_made_up_token_makes_no_outbound_call(
    async_client: httpx.AsyncClient, recorded_check: list[httpx.Request]
) -> None:
    response = await async_client.post(
        RESET_ROUTE,
        json={"token": uuid.uuid4().hex, "new_password": BREACHED},
    )
    assert response.status_code == 400, response.text
    assert recorded_check == []


async def test_reset_with_a_breached_password_keeps_the_link_usable(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    recorded_check: list[httpx.Request],
) -> None:
    user = await make_user(db_async)
    token = await modern_service.issue(
        db_async, "password-reset", user_id=user.id, data={"email": user.email}
    )
    await db_async.commit()
    refused = await async_client.post(
        RESET_ROUTE, json={"token": token, "new_password": BREACHED}
    )
    assert refused.status_code == 400, refused.text
    assert len(recorded_check) == 1
    accepted = await async_client.post(
        RESET_ROUTE, json={"token": token, "new_password": CLEAN}
    )
    assert accepted.status_code == 200, accepted.text


@pytest.mark.usefixtures("db_async")
async def test_setup_confirm_with_a_made_up_token_makes_no_outbound_call(
    async_client: httpx.AsyncClient, recorded_check: list[httpx.Request]
) -> None:
    response = await async_client.post(
        SETUP_CONFIRM_ROUTE,
        json={"token": uuid.uuid4().hex, "new_password": BREACHED},
    )
    assert response.status_code == 400, response.text
    assert recorded_check == []


@pytest.mark.usefixtures("breach_check")
async def test_login_with_a_stored_breached_password_still_works(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """The check runs when a password is set, never at sign-in."""
    user = await make_user(db_async, password=BREACHED)
    response = await async_client.post(
        TOKEN_ROUTE, data={"username": user.email, "password": BREACHED}
    )
    assert response.status_code == 200, response.text
    assert response.json()["access_token"]


async def test_a_slow_provider_does_not_block_a_password_change(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(auth_settings, "BREACH_CHECK_ENABLED", True)
    monkeypatch.setattr(breached_passwords, "_transport", _SlowTransport())
    monkeypatch.setattr(breached_passwords, "TIMEOUT_SECONDS", 0.05)
    user = await make_user(db_async, password=CURRENT)
    response = await async_client.patch(
        PASSWORD_ROUTE,
        headers=_headers(user.id),
        json={"current_password": CURRENT, "new_password": CLEAN},
    )
    assert response.status_code == 200, response.text
    await db_async.refresh(user)
    assert verify_password(CLEAN, user.hashed_password)
