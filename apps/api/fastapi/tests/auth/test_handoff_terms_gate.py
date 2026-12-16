"""The handoff refuses an account that has not agreed to the current terms (#3661)."""

import secrets

import pytest
from pydantic import SecretStr

from src.auth import app_service, service, terms
from src.auth.config import auth_settings
from src.auth.models import TermsAcceptance, User
from src.auth.utils import get_password_hash
from src.utils.datetime import utc_now

pytestmark = pytest.mark.real_terms_gate

SECRET = "bookings-test-client-secret"


@pytest.fixture(autouse=True)
async def _seeded(monkeypatch, db_async):
    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db_async)
    monkeypatch.setattr(auth_settings, "BOOKINGS_SSO_CLIENT_SECRET", SecretStr(SECRET))
    monkeypatch.setattr(app_service, "send_email", lambda **_: None)


async def _session(db_async, *, version: str | None) -> str:
    user = User(
        email="agree-gate@example.com",
        username="agree-gate",
        first_name="Agree",
        last_name="Gate",
        hashed_password=get_password_hash("Gate-password-123!"),
        email_verified_at=utc_now(),
    )
    db_async.add(user)
    await db_async.commit()
    if version is not None:
        db_async.add(
            TermsAcceptance(
                user_id=user.id,
                terms_version=version,
                privacy_version=version,
                source=terms.SOURCE_SIGN_IN,
            )
        )
        await db_async.commit()
    _, secret = await service.create_session(
        session=db_async, user=user, app_name="auth"
    )
    return secret


async def _start(async_client, token, app="bookings", join=False):
    return await async_client.post(
        f"/api/v1/auth/apps/{app}/handoff",
        json={
            "session_token": token,
            "state": secrets.token_urlsafe(24),
            "join": join,
        },
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("version", [None, "2020-01-01"])
@pytest.mark.parametrize("join", [False, True])
async def test_unaccepted_account_is_refused(async_client, db_async, version, join):
    token = await _session(db_async, version=version)
    response = await _start(async_client, token, join=join)
    assert response.status_code == 403, response.text
    body = response.json()
    assert body["code"] == terms.TERMS_ACCEPTANCE_REQUIRED_CODE
    assert body["detail"] == terms.ACCEPTANCE_REQUIRED_DETAIL


@pytest.mark.asyncio
async def test_refusal_grants_nothing(async_client, db_async):
    """A refused join does not connect the app or issue a code."""
    from sqlalchemy import func, select

    from src.auth.modern_models import AuthChallenge

    token = await _session(db_async, version=None)
    await _start(async_client, token, join=True)
    count = await db_async.scalar(select(func.count()).select_from(AuthChallenge))
    assert count == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("join", [False, True])
async def test_accepted_account_passes(async_client, db_async, join):
    token = await _session(db_async, version=terms.CURRENT_TERMS_VERSION)
    response = await _start(async_client, token, join=join)
    assert response.status_code == 200, response.text
    assert response.json()["code"]


@pytest.mark.asyncio
async def test_account_app_is_exempt(async_client, db_async, monkeypatch):
    monkeypatch.setattr(auth_settings, "ACCOUNT_SSO_CLIENT_SECRET", SecretStr(SECRET))
    token = await _session(db_async, version=None)
    response = await _start(async_client, token, app="account")
    assert response.status_code == 200, response.text
