import re

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.modern_service import issue
from src.auth.permissions import ALL_PERMISSION_KEYS
from src.auth.schemas import UserCreate
from src.auth.service import create_user
from src.auth.utils import verify_password
from src.config import settings
from tests.auth.test_sign_in_setup import encryption_keys as encryption_keys
from tests.auth.test_sign_in_setup import mfa_headers
from tests.factories import make_role_with_permission, make_user
from tests.utils.utils import random_email, random_lower_string


async def test_get_access_token(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Test successful login with correct credentials."""
    _ = db_async
    login_data = {
        "username": settings.FIRST_SUPERUSER,
        "password": settings.FIRST_SUPERUSER_PASSWORD,
    }
    r = await async_client.post(f"{settings.API_V1_STR}/auth/token", data=login_data)
    tokens = r.json()
    assert r.status_code == 200
    assert "access_token" in tokens
    assert tokens["access_token"]


async def test_create_persisted_session(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    """Test session-backed login for web clients."""
    _ = db_async
    response = await async_client.post(
        f"{settings.API_V1_STR}/auth/sessions",
        json={
            "email": settings.FIRST_SUPERUSER,
            "password": settings.FIRST_SUPERUSER_PASSWORD,
            "app_name": "admin-gms",
        },
    )
    payload = response.json()

    assert response.status_code == 200
    assert payload["session_token"]
    assert payload["access_token"]
    assert payload["session"]["app_name"] == "admin-gms"
    assert payload["session"]["client_type"] == "web"
    assert payload["user"]["email"] == settings.FIRST_SUPERUSER
    assert set(payload["user"]) == {
        "email",
        "full_name",
        "has_photo",
        "id",
        "is_active",
        "is_superuser",
        "phone",
    }
    # Profile fields stay empty without a consent grant (#2541, ADR-0072).
    assert payload["user"]["phone"] is None
    assert payload["user"]["has_photo"] is None
    assert payload["token_type"] == "bearer"


async def test_exchange_session_for_access_token(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    """Test exchanging a persisted session for a short-lived access token."""
    _ = db_async
    login_response = await async_client.post(
        f"{settings.API_V1_STR}/auth/sessions",
        json={
            "email": settings.FIRST_SUPERUSER,
            "password": settings.FIRST_SUPERUSER_PASSWORD,
            "app_name": "admin-gms",
        },
    )
    session_token = login_response.json()["session_token"]

    exchange_response = await async_client.post(
        f"{settings.API_V1_STR}/auth/sessions/access-token",
        json={"session_token": session_token},
    )
    exchange_payload = exchange_response.json()

    assert exchange_response.status_code == 200
    assert exchange_payload["access_token"]

    me_response = await async_client.get(
        f"{settings.API_V1_STR}/auth/staff/me",
        headers={"Authorization": f"Bearer {exchange_payload['access_token']}"},
    )
    assert me_response.status_code == 200
    assert me_response.json()["email"] == settings.FIRST_SUPERUSER


async def test_refresh_session_rotates_secret(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    """Test refreshing a session rotates the opaque session secret."""
    _ = db_async
    login_response = await async_client.post(
        f"{settings.API_V1_STR}/auth/sessions",
        json={
            "email": settings.FIRST_SUPERUSER,
            "password": settings.FIRST_SUPERUSER_PASSWORD,
        },
    )
    old_session_token = login_response.json()["session_token"]

    refresh_response = await async_client.post(
        f"{settings.API_V1_STR}/auth/sessions/refresh",
        json={"session_token": old_session_token},
    )
    refresh_payload = refresh_response.json()

    assert refresh_response.status_code == 200
    assert refresh_payload["session_token"]
    assert refresh_payload["session_token"] != old_session_token

    stale_exchange = await async_client.post(
        f"{settings.API_V1_STR}/auth/sessions/access-token",
        json={"session_token": old_session_token},
    )
    assert stale_exchange.status_code == 401

    fresh_exchange = await async_client.post(
        f"{settings.API_V1_STR}/auth/sessions/access-token",
        json={"session_token": refresh_payload["session_token"]},
    )
    assert fresh_exchange.status_code == 200


async def test_logout_revokes_session(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    """Test logging out revokes the supplied session."""
    _ = db_async
    login_response = await async_client.post(
        f"{settings.API_V1_STR}/auth/sessions",
        json={
            "email": settings.FIRST_SUPERUSER,
            "password": settings.FIRST_SUPERUSER_PASSWORD,
        },
    )
    session_token = login_response.json()["session_token"]

    logout_response = await async_client.post(
        f"{settings.API_V1_STR}/auth/sessions/logout",
        json={"session_token": session_token},
    )
    assert logout_response.status_code == 200
    assert logout_response.json()["message"] == "Signed out successfully"

    exchange_response = await async_client.post(
        f"{settings.API_V1_STR}/auth/sessions/access-token",
        json={"session_token": session_token},
    )
    assert exchange_response.status_code == 401


async def test_logout_all_revokes_every_session(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    """Test logging out all sessions invalidates multiple active sessions."""
    _ = db_async
    first_login = await async_client.post(
        f"{settings.API_V1_STR}/auth/sessions",
        json={
            "email": settings.FIRST_SUPERUSER,
            "password": settings.FIRST_SUPERUSER_PASSWORD,
            "app_name": "admin-gms",
        },
    )
    second_login = await async_client.post(
        f"{settings.API_V1_STR}/auth/sessions",
        json={
            "email": settings.FIRST_SUPERUSER,
            "password": settings.FIRST_SUPERUSER_PASSWORD,
            "app_name": "wxwatch",
        },
    )
    first_token = first_login.json()["session_token"]
    second_token = second_login.json()["session_token"]

    logout_all = await async_client.post(
        f"{settings.API_V1_STR}/auth/sessions/logout-all",
        json={"session_token": first_token},
    )
    assert logout_all.status_code == 200
    assert logout_all.json()["message"] == "Signed out from all sessions successfully"

    first_exchange = await async_client.post(
        f"{settings.API_V1_STR}/auth/sessions/access-token",
        json={"session_token": first_token},
    )
    second_exchange = await async_client.post(
        f"{settings.API_V1_STR}/auth/sessions/access-token",
        json={"session_token": second_token},
    )
    assert first_exchange.status_code == 401
    assert second_exchange.status_code == 401


@pytest.mark.usefixtures("db_async")
async def test_get_access_token_incorrect_password(
    async_client: httpx.AsyncClient,
) -> None:
    """Test login failure with incorrect password."""
    login_data = {
        "username": settings.FIRST_SUPERUSER,
        "password": "incorrect",
    }
    r = await async_client.post(f"{settings.API_V1_STR}/auth/token", data=login_data)
    assert r.status_code == 400


async def test_use_access_token(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    r = await async_client.get(
        f"{settings.API_V1_STR}/auth/staff/me",
        headers=superuser_token_headers_async,
    )
    result = r.json()
    assert r.status_code == 200
    assert result["email"] == settings.FIRST_SUPERUSER


async def test_recover_password_returns_success_for_unknown_email(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    """Password recovery should not leak whether an email exists."""
    r = await async_client.post(
        f"{settings.API_V1_STR}/auth/password/recovery",
        headers=superuser_token_headers_async,
        json={"email": "nonexistent@example.com"},
    )
    assert r.status_code == 200


async def test_recovery_preview_takes_email_in_body(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    """The superuser preview reads the email from the body, never the URL."""
    url = f"{settings.API_V1_STR}/auth/password/recovery/preview"
    r = await async_client.post(
        url,
        headers=superuser_token_headers_async,
        json={"email": settings.FIRST_SUPERUSER},
    )
    assert r.status_code == 200
    assert "text/html" in r.headers["content-type"]
    assert r.headers["x-email-subject"]
    r = await async_client.post(
        url,
        headers=superuser_token_headers_async,
        json={"email": "nonexistent@example.com"},
    )
    assert r.status_code == 404


@pytest.mark.parametrize("route", ["reset", "reset/sign-in"])
async def test_the_previewed_reset_link_resets_nothing(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
    route: str,
) -> None:
    """The preview stores no challenge, so its link is not a working one. That is why it
    needs no step-up (docs/security.md); a preview that minted a live link would."""
    monkeypatch.setattr(settings, "FRONTEND_HOST", "https://auth.example.test")
    preview = await async_client.post(
        f"{settings.API_V1_STR}/auth/password/recovery/preview",
        headers=superuser_token_headers_async,
        json={"email": settings.FIRST_SUPERUSER},
    )
    links = re.findall(r"token=([^\"&<\s]+)", preview.text)
    assert links, "the preview shows no reset link: this test proves nothing"
    response = await async_client.post(
        f"{settings.API_V1_STR}/auth/password/{route}",
        json={"token": links[0], "new_password": "a-new-long-password-9"},
    )
    assert response.status_code == 400, response.text


@pytest.mark.usefixtures("encryption_keys")
async def test_no_permission_key_opens_the_recovery_preview(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Superuser-only on purpose (#3424 slice 4): it says whether an address has an account."""
    holder = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, *sorted(ALL_PERMISSION_KEYS))
    holder.roles = [role]
    await db_async.commit()
    response = await async_client.post(
        f"{settings.API_V1_STR}/auth/password/recovery/preview",
        headers=await mfa_headers(db_async, holder),
        json={"email": settings.FIRST_SUPERUSER},
    )
    assert response.status_code == 403


@pytest.mark.usefixtures("db_async")
async def test_reset_password_invalid_token(
    async_client: httpx.AsyncClient,
) -> None:
    """Reset with an invalid token returns 400."""
    r = await async_client.post(
        f"{settings.API_V1_STR}/auth/password/reset",
        json={"new_password": "long-new-password", "token": "invalid"},
    )
    assert r.status_code == 400


async def test_reset_password(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    """Valid reset token changes the password."""
    email = random_email()
    user = await create_user(
        session=db_async,
        user_create=UserCreate(
            email=email,
            username=f"reset_{random_lower_string()[:12]}",
            password="oldpassword1",
            first_name="Reset",
            last_name="Test",
        ),
    )
    token = await issue(
        db_async, "password-reset", user_id=user.id, data={"email": email}
    )
    await db_async.commit()
    r = await async_client.post(
        f"{settings.API_V1_STR}/auth/password/reset",
        json={"new_password": "newpassword123", "token": token},
    )
    assert r.status_code == 200
    await db_async.refresh(user)
    assert verify_password("newpassword123", user.hashed_password)


async def test_recovery_reply_is_the_same_when_mail_fails(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A mail provider refusal must not turn a registered address into a 500.

    The break-test of 28 Nov 2026 saw 500 for registered and 200 for unknown
    addresses whenever Resend refused, which told anyone who had an account.
    """
    from sqlalchemy import select

    from src.auth.modern_models import AuthChallenge
    from src.auth.routers import login

    user = await create_user(
        session=db_async,
        user_create=UserCreate(
            email=random_email(),
            username=f"recover_{random_lower_string()[:12]}",
            password="oldpassword1",
            first_name="Recover",
            last_name="Test",
        ),
    )
    sent: list[str] = []

    def refuse(**kwargs: object) -> None:
        sent.append(str(kwargs["email_to"]))
        raise RuntimeError("provider refused")

    monkeypatch.setattr(login, "send_email", refuse)
    replies = []
    for address in (user.email, random_email()):
        response = await async_client.post(
            f"{settings.API_V1_STR}/auth/password/recovery", json={"email": address}
        )
        replies.append((response.status_code, response.json()))
    assert replies[0] == replies[1]
    assert replies[0][0] == 200
    assert sent == [user.email]
    challenge = await db_async.scalar(
        select(AuthChallenge).where(
            AuthChallenge.user_id == user.id,
            AuthChallenge.purpose == "password-reset",
        )
    )
    assert challenge is not None
