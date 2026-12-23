"""The leaked-password check holds no transaction while the outside service answers (#2842).

Each caller of ``refuse_if_breached`` hands over its session, and the check ends that
session's transaction just before the request goes out. A spy around the check records
the session; the fake range service records whether that session was in a transaction
at the moment the request arrived. The password used is the listed one, so each route
stops at the check and changes nothing.
"""

import hashlib
import uuid
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import breached_passwords, modern_service, onboarding, sign_in_setup
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.utils import create_access_token
from src.database import async_session_factory
from tests.factories import make_user

BREACHED = "breached-passphrase-2026"
CURRENT = "password123"
CLEAN = "a-fresh-unlisted-phrase-7"


def _digest(password: str) -> str:
    return (
        hashlib.sha1(password.encode("utf-8"), usedforsecurity=False)
        .hexdigest()
        .upper()
    )


class _Watch:
    """What the fake range service saw: for each request, was the caller's session in
    a transaction (None when the caller passed no session at all)."""

    def __init__(self) -> None:
        self.sessions: list[AsyncSession | None] = []
        self.open_at_request: list[bool | None] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        session = self.sessions[-1] if self.sessions else None
        self.open_at_request.append(
            None if session is None else session.in_transaction()
        )
        breached = _digest(BREACHED)
        if request.url.path.rsplit("/", 1)[-1] == breached[:5]:
            return httpx.Response(200, text=f"{breached[5:]}:12\r\nFFFFFF:0\r\n")
        return httpx.Response(200, text="")


@pytest.fixture
def watch(monkeypatch: pytest.MonkeyPatch) -> _Watch:
    seen = _Watch()
    real = breached_passwords.refuse_if_breached

    async def spy(password: str, **kwargs: Any) -> None:
        seen.sessions.append(kwargs.get("session"))
        await real(password, **kwargs)

    monkeypatch.setattr(auth_settings, "BREACH_CHECK_ENABLED", True)
    monkeypatch.setattr(breached_passwords, "refuse_if_breached", spy)
    monkeypatch.setattr(
        breached_passwords, "_transport", httpx.MockTransport(seen.handler)
    )
    return seen


def _headers(user_id: uuid.UUID) -> dict[str, str]:
    return {
        "Authorization": "Bearer " + create_access_token(user_id, timedelta(minutes=5))
    }


async def test_the_check_ends_an_open_transaction_before_it_asks(
    db_async: AsyncSession, watch: _Watch
) -> None:
    await db_async.execute(text("select 1"))
    assert db_async.in_transaction()
    with pytest.raises(breached_passwords.BreachedPasswordError):
        await breached_passwords.refuse_if_breached(BREACHED, session=db_async)
    assert watch.open_at_request == [False]
    assert not db_async.in_transaction()


async def test_the_check_is_the_one_that_ends_it(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The fake service looks at the session itself, with no spy in between."""
    seen: list[bool] = []

    def handler(_: httpx.Request) -> httpx.Response:
        seen.append(db_async.in_transaction())
        return httpx.Response(200, text="")

    monkeypatch.setattr(auth_settings, "BREACH_CHECK_ENABLED", True)
    monkeypatch.setattr(breached_passwords, "_transport", httpx.MockTransport(handler))
    await db_async.execute(text("select 1"))
    await breached_passwords.refuse_if_breached(CLEAN, session=db_async)
    assert seen == [False]


async def test_a_check_that_is_off_leaves_the_transaction_alone(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, text="")

    monkeypatch.setattr(auth_settings, "BREACH_CHECK_ENABLED", False)
    monkeypatch.setattr(breached_passwords, "_transport", httpx.MockTransport(handler))
    await db_async.execute(text("select 1"))
    await breached_passwords.refuse_if_breached(CLEAN, session=db_async)
    assert calls == []
    assert db_async.in_transaction()


# One case per route that calls the check. Each stops at the check (the listed
# password) and the fake service must have found the request's session without a
# transaction.


@pytest.mark.usefixtures("skip_freshness_gate")
async def test_password_change_asks_with_no_transaction_open(
    async_client: httpx.AsyncClient, db_async: AsyncSession, watch: _Watch
) -> None:
    user = await make_user(db_async, password=CURRENT)
    response = await async_client.patch(
        "/api/v1/auth/users/me/password",
        headers=_headers(user.id),
        json={"current_password": CURRENT, "new_password": BREACHED},
    )
    assert response.status_code == 400, response.text
    assert watch.open_at_request == [False]


@pytest.mark.usefixtures("db_async")
async def test_admin_create_asks_with_no_transaction_open(
    async_client: httpx.AsyncClient,
    watch: _Watch,
    superuser_token_headers_async: dict[str, str],
) -> None:
    response = await async_client.post(
        "/api/v1/auth/users",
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
    assert watch.open_at_request == [False]


async def test_admin_update_asks_with_no_transaction_open(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    watch: _Watch,
    superuser_token_headers_async: dict[str, str],
) -> None:
    target = await make_user(db_async, password=CURRENT)
    response = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        headers=superuser_token_headers_async,
        json={"password": BREACHED},
    )
    assert response.status_code == 400, response.text
    assert watch.open_at_request == [False]


@pytest.mark.parametrize(
    "route", ["/api/v1/auth/password/reset", "/api/v1/auth/password/reset/sign-in"]
)
async def test_password_reset_asks_with_no_transaction_open(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    watch: _Watch,
    route: str,
) -> None:
    user = await make_user(db_async)
    token = await modern_service.issue(
        db_async, "password-reset", user_id=user.id, data={"email": user.email}
    )
    await db_async.commit()
    response = await async_client.post(
        route, json={"token": token, "new_password": BREACHED}
    )
    assert response.status_code == 400, response.text
    assert watch.open_at_request == [False]


async def test_email_link_confirm_asks_with_no_transaction_open(
    async_client: httpx.AsyncClient, db_async: AsyncSession, watch: _Watch
) -> None:
    user = await make_user(db_async)
    token = await modern_service.issue(
        db_async, "email", user_id=user.id, data={"email": user.email}
    )
    await db_async.commit()
    response = await async_client.post(
        "/api/v1/auth/password/setup/confirm",
        json={"token": token, "new_password": BREACHED},
    )
    assert response.status_code == 400, response.text
    assert watch.open_at_request == [False]


@pytest.mark.parametrize("purpose", [onboarding.PURPOSE, sign_in_setup.PURPOSE])
async def test_activation_link_asks_with_no_transaction_open(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    watch: _Watch,
    purpose: str,
) -> None:
    user = await make_user(db_async)
    token = await modern_service.issue(
        db_async, purpose, user_id=user.id, data={"email": user.email}
    )
    await db_async.commit()
    response = await async_client.post(
        "/api/v1/auth/onboarding/activate",
        json={"token": token, "new_password": BREACHED},
    )
    assert response.status_code == 400, response.text
    assert watch.open_at_request == [False]


async def test_adding_a_first_password_asks_with_no_transaction_open(
    async_client: httpx.AsyncClient, db_async: AsyncSession, watch: _Watch
) -> None:
    _, headers = await _code_only_session(db_async)
    response = await async_client.post(
        "/api/v1/auth/users/me/password",
        json={"new_password": BREACHED},
        headers=headers,
    )
    assert response.status_code == 400, response.text
    assert watch.open_at_request == [False]


async def test_adding_a_first_password_reads_the_account_again_after_the_pause(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Another request gives the account a password while the service is being asked.
    The account was locked before the pause; it is locked and read again after it, so
    this request is refused and the other one's password stands."""
    user, headers = await _code_only_session(db_async)
    other = "another-request-passphrase-3"
    seen: list[bool] = []

    async def other_request_sets_a_password() -> None:
        async with async_session_factory() as second:
            row = (await second.scalars(select(User).where(User.id == user.id))).one()
            from src.auth.utils import get_password_hash_async

            row.hashed_password = await get_password_hash_async(other)
            row.password_setup_pending = False
            await second.commit()

    class _Transport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, _request: httpx.Request) -> httpx.Response:
            # Would wait forever on the row lock if the first request still held it.
            await other_request_sets_a_password()
            seen.append(True)
            return httpx.Response(200, text="")

    monkeypatch.setattr(auth_settings, "BREACH_CHECK_ENABLED", True)
    monkeypatch.setattr(breached_passwords, "_transport", _Transport())
    response = await async_client.post(
        "/api/v1/auth/users/me/password", json={"new_password": CLEAN}, headers=headers
    )
    assert seen == [True]
    assert response.status_code == 400, response.text
    assert "already has a password" in response.json()["detail"]
    await db_async.refresh(user)
    from src.auth.utils import verify_password

    assert verify_password(other, user.hashed_password)


async def _code_only_session(db: AsyncSession) -> tuple[User, dict[str, str]]:
    from src.auth import service
    from src.utils.datetime import utc_now

    user = await make_user(db)
    user.password_setup_pending = True
    await db.commit()
    db_session, _ = await service.create_session(
        session=db,
        user=user,
        client_type="web",
        app_name="auth",
        enforce_approval=False,
        email_code_verified_at=utc_now() - timedelta(minutes=1),
    )
    token, _ = service.issue_access_token_for_user(
        user=user,
        expires_delta=service.get_session_access_token_expires_delta(),
        db_session=db_session,
    )
    return user, {"Authorization": f"Bearer {token}"}


async def _change_hash_elsewhere(user_id: uuid.UUID, password: str) -> None:
    from src.auth.utils import get_password_hash_async

    async with async_session_factory() as second:
        row = (await second.scalars(select(User).where(User.id == user_id))).one()
        row.hashed_password = await get_password_hash_async(password)
        await second.commit()


@pytest.mark.usefixtures("skip_freshness_gate")
async def test_a_password_changed_during_the_pause_is_not_overwritten(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The old password was checked, then the outside question ran; another request
    changed the password meanwhile. This one is refused (409) and theirs stands."""
    from src.auth.utils import verify_password

    user = await make_user(db_async, password=CURRENT)
    other = "set-by-another-request-9"

    class _Transport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, _request: httpx.Request) -> httpx.Response:
            await _change_hash_elsewhere(user.id, other)
            return httpx.Response(200, text="")

    monkeypatch.setattr(auth_settings, "BREACH_CHECK_ENABLED", True)
    monkeypatch.setattr(breached_passwords, "_transport", _Transport())
    response = await async_client.patch(
        "/api/v1/auth/users/me/password",
        headers=_headers(user.id),
        json={"current_password": CURRENT, "new_password": CLEAN},
    )
    assert response.status_code == 409, response.text
    assert "changed meanwhile" in response.json()["detail"]
    await db_async.refresh(user)
    assert verify_password(other, user.hashed_password)


async def test_one_reset_link_cannot_win_twice(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """The link is spent in the transaction that writes the password: of two requests
    with one link, one succeeds and the other is told the link is used up."""
    import asyncio

    user = await make_user(db_async)
    token = await modern_service.issue(
        db_async, "password-reset", user_id=user.id, data={"email": user.email}
    )
    await db_async.commit()
    first, second = await asyncio.gather(
        *(
            async_client.post(
                "/api/v1/auth/password/reset",
                json={"token": token, "new_password": f"{CLEAN}-{n}"},
            )
            for n in range(2)
        )
    )
    assert sorted([first.status_code, second.status_code]) == [200, 400]


async def test_a_session_revoked_during_the_pause_cannot_add_the_password(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.auth.models import Session as LoginSession
    from src.utils.datetime import utc_now

    user, headers = await _code_only_session(db_async)
    login_id = (
        await db_async.scalars(
            select(LoginSession.id).where(LoginSession.user_id == user.id)
        )
    ).one()

    class _Transport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, _request: httpx.Request) -> httpx.Response:
            async with async_session_factory() as second:
                row = await second.get(LoginSession, login_id)
                assert row is not None
                row.revoked_at = utc_now()
                await second.commit()
            return httpx.Response(200, text="")

    monkeypatch.setattr(auth_settings, "BREACH_CHECK_ENABLED", True)
    monkeypatch.setattr(breached_passwords, "_transport", _Transport())
    response = await async_client.post(
        "/api/v1/auth/users/me/password", json={"new_password": CLEAN}, headers=headers
    )
    assert response.status_code == 401, response.text
    await db_async.refresh(user)
    assert user.password_setup_pending is True
