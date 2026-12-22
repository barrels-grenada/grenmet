"""A password reset signs the person in (#3085).

The emailed link is the proof of the mailbox, as it is for a code sign-in. After the new
password is saved the person gets a session straight away. An account with two-step
verification still has to give its authenticator code first, with nothing changed until
it is right. Every other session ends, as with any password change.
"""

from datetime import timedelta

import httpx
import pyotp
import pytest
from cryptography.fernet import Fernet
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import modern_service, service
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.utils import verify_password
from tests.factories import make_user
from tests.totp_codes import wrong_authenticator_code

ROUTE = "/api/v1/auth/password/reset/sign-in"
NEW_PASSWORD = "a-fresh-unlisted-phrase-7"
MFA_REQUIRED = "Two-factor authentication code required or invalid"


@pytest.fixture(autouse=True)
def encryption_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )


async def _link(db: AsyncSession, user: User) -> str:
    token = await modern_service.issue(
        db,
        "password-reset",
        user_id=user.id,
        data={"email": user.email},
        minutes=int(timedelta(hours=1).total_seconds() // 60),
    )
    await db.commit()
    return token


async def test_reset_signs_the_person_in(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    token = await _link(db_async, user)

    response = await async_client.post(
        ROUTE, json={"token": token, "new_password": NEW_PASSWORD}
    )

    assert response.status_code == 200
    body = response.json()
    session = body["session"]
    assert session["session_token"]
    assert session["user"]["email"] == user.email
    await db_async.refresh(user)
    assert verify_password(NEW_PASSWORD, user.hashed_password)
    # The new session works: its access token reads the account.
    me = await async_client.get(
        "/api/v1/auth/users/me",
        headers={"Authorization": f"Bearer {session['access_token']}"},
    )
    assert me.status_code == 200


async def test_reset_ends_every_other_session(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    _, old_secret = await service.create_session(
        session=db_async, user=user, client_type="web", enforce_approval=False
    )
    token = await _link(db_async, user)

    response = await async_client.post(
        ROUTE, json={"token": token, "new_password": NEW_PASSWORD}
    )

    assert response.status_code == 200
    assert (
        await service.get_active_session_by_secret(
            session=db_async, session_secret=old_secret
        )
        is None
    )
    new_secret = response.json()["session"]["session_token"]
    assert (
        await service.get_active_session_by_secret(
            session=db_async, session_secret=new_secret
        )
        is not None
    )


async def test_two_step_account_must_give_its_authenticator_code_first(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    secret = pyotp.random_base32()
    user.totp_secret = secret
    user.totp_enabled = True
    db_async.add(user)
    await db_async.commit()
    old_hash = user.hashed_password
    token = await _link(db_async, user)

    missing = await async_client.post(
        ROUTE, json={"token": token, "new_password": NEW_PASSWORD}
    )
    assert missing.status_code == 400
    assert missing.json()["detail"] == MFA_REQUIRED
    wrong = await async_client.post(
        ROUTE,
        json={
            "token": token,
            "new_password": NEW_PASSWORD,
            "totp_code": wrong_authenticator_code(secret),
        },
    )
    assert wrong.status_code == 400
    # Nothing changed and the link is still good.
    await db_async.refresh(user)
    assert user.hashed_password == old_hash

    right = await async_client.post(
        ROUTE,
        json={
            "token": token,
            "new_password": NEW_PASSWORD,
            "totp_code": pyotp.TOTP(secret).now(),
        },
    )
    assert right.status_code == 200
    assert right.json()["session"]["session"]["mfa_verified_at"] is not None
    await db_async.refresh(user)
    assert verify_password(NEW_PASSWORD, user.hashed_password)


async def test_the_link_works_once(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    token = await _link(db_async, user)
    body = {"token": token, "new_password": NEW_PASSWORD}
    assert (await async_client.post(ROUTE, json=body)).status_code == 200
    assert (await async_client.post(ROUTE, json=body)).status_code == 400


@pytest.mark.usefixtures("db_async")
async def test_a_made_up_link_is_refused(async_client: httpx.AsyncClient) -> None:
    response = await async_client.post(
        ROUTE, json={"token": "made-up", "new_password": NEW_PASSWORD}
    )
    assert response.status_code == 400
    assert "session" not in response.json()


async def test_a_code_only_account_is_not_signed_in(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Password sign-in refuses accounts still waiting to set a password."""
    user = await make_user(db_async)
    user.password_setup_pending = True
    db_async.add(user)
    await db_async.commit()
    token = await _link(db_async, user)

    response = await async_client.post(
        ROUTE, json={"token": token, "new_password": NEW_PASSWORD}
    )

    assert response.status_code == 200
    assert response.json()["session"] is None


async def test_the_old_reset_route_still_returns_no_session(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    token = await _link(db_async, user)
    response = await async_client.post(
        "/api/v1/auth/password/reset",
        json={"token": token, "new_password": NEW_PASSWORD},
    )
    assert response.status_code == 200
    assert "session" not in response.json()
