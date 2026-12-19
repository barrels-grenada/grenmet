"""App-scoped sign-in and join refuse an account that has not agreed to the current
terms (#4047), as the handoff does (#3661).

The old email-code routes are not covered: they record the agreement themselves and
are being retired (#3777).
"""

import pytest
from pydantic import SecretStr
from sqlalchemy import func, select

from src.auth import app_service, modern_service, service, terms
from src.auth.config import auth_settings
from src.auth.models import AppConnection, TermsAcceptance, User
from tests.factories import make_user

pytestmark = pytest.mark.real_terms_gate

PASSWORD = "password123"
LOGIN = "/api/v1/auth/apps/events/login"
GOOGLE_FINISH = "/api/v1/auth/apps/events/google/finish"
JOIN = "/api/v1/auth/account/apps/events/join"


@pytest.fixture(autouse=True)
async def _seeded(monkeypatch, db_async):
    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db_async)
    monkeypatch.setattr(auth_settings, "GOOGLE_CLIENT_ID", "test-google-client")
    monkeypatch.setattr(
        auth_settings, "EVENTS_GOOGLE_REDIRECT_URI", "https://events.example.test/cb"
    )
    monkeypatch.setattr(
        auth_settings,
        "EVENTS_SSO_CLIENT_SECRET",
        SecretStr("events-test-client-secret"),
    )
    monkeypatch.setattr(app_service, "send_email", lambda **_: None)


async def _account(db_async, *, version: str | None) -> User:
    user = await make_user(db_async, password=PASSWORD)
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
    return user


async def _connections(db_async, user: User) -> int:
    return await db_async.scalar(
        select(func.count())
        .select_from(AppConnection)
        .where(AppConnection.user_id == user.id)
    )


async def _google_challenge(db_async, user: User) -> str:
    token = await modern_service.issue(
        db_async,
        "gl:events",
        user_id=user.id,
        data={"subject": f"google-{user.id}", "email": user.email},
    )
    await db_async.commit()
    return token


def _assert_terms_required(response) -> None:
    assert response.status_code == 403, response.text
    body = response.json()
    assert body["code"] == terms.TERMS_ACCEPTANCE_REQUIRED_CODE
    assert body["detail"] == terms.ACCEPTANCE_REQUIRED_DETAIL


@pytest.mark.parametrize("version", [None, "2020-01-01"])
async def test_password_sign_in_is_refused_and_grants_nothing(
    async_client, db_async, version
):
    user = await _account(db_async, version=version)
    response = await async_client.post(
        LOGIN, json={"email": user.email, "password": PASSWORD}
    )
    _assert_terms_required(response)
    assert await _connections(db_async, user) == 0


async def test_password_sign_in_passes_once_agreed(async_client, db_async):
    user = await _account(db_async, version=terms.CURRENT_TERMS_VERSION)
    response = await async_client.post(
        LOGIN, json={"email": user.email, "password": PASSWORD}
    )
    assert response.status_code == 200, response.text
    assert response.json()["session_token"]


async def test_wrong_password_does_not_reveal_the_terms_state(async_client, db_async):
    user = await _account(db_async, version=None)
    response = await async_client.post(
        LOGIN, json={"email": user.email, "password": "not-the-password-1"}
    )
    assert response.status_code == 400, response.text


@pytest.mark.parametrize("version", [None, "2020-01-01"])
async def test_google_finish_is_refused_and_grants_nothing(
    async_client, db_async, version
):
    user = await _account(db_async, version=version)
    token = await _google_challenge(db_async, user)
    response = await async_client.post(GOOGLE_FINISH, json={"challenge": token})
    _assert_terms_required(response)
    assert await _connections(db_async, user) == 0


async def test_google_finish_passes_once_agreed(async_client, db_async):
    user = await _account(db_async, version=terms.CURRENT_TERMS_VERSION)
    token = await _google_challenge(db_async, user)
    response = await async_client.post(GOOGLE_FINISH, json={"challenge": token})
    assert response.status_code == 200, response.text


async def _account_secret(db_async, user: User) -> str:
    _, secret = await service.create_session(
        session=db_async, user=user, app_name="auth"
    )
    return secret


@pytest.mark.parametrize("version", [None, "2020-01-01"])
async def test_join_is_refused_and_grants_nothing(async_client, db_async, version):
    user = await _account(db_async, version=version)
    secret = await _account_secret(db_async, user)
    response = await async_client.post(JOIN, json={"session_token": secret})
    _assert_terms_required(response)
    assert await _connections(db_async, user) == 0


async def test_join_passes_once_agreed(async_client, db_async):
    user = await _account(db_async, version=terms.CURRENT_TERMS_VERSION)
    secret = await _account_secret(db_async, user)
    response = await async_client.post(JOIN, json={"session_token": secret})
    assert response.status_code == 200, response.text
    assert response.json()["joined"] is True
    assert await _connections(db_async, user) == 1


async def _phone_sign_in(async_client, db_async, monkeypatch, user: User):
    monkeypatch.setattr(auth_settings, "PHONE_OTP_PROVIDER", "console")
    phone = "+14734401234"
    user.phone_e164 = phone
    await db_async.commit()
    code = await app_service._issue_code(
        db_async, purpose="phone:events", target=phone, user_id=user.id
    )
    await db_async.commit()
    return await async_client.post(
        "/api/v1/auth/apps/events/phone-code/verify",
        json={"phone": phone, "code": code},
    )


@pytest.mark.parametrize("version", [None, "2020-01-01"])
async def test_phone_code_sign_in_is_refused_and_grants_nothing(
    async_client, db_async, monkeypatch, version
):
    user = await _account(db_async, version=version)
    response = await _phone_sign_in(async_client, db_async, monkeypatch, user)
    _assert_terms_required(response)
    assert await _connections(db_async, user) == 0


async def test_phone_code_sign_in_passes_once_agreed(
    async_client, db_async, monkeypatch
):
    user = await _account(db_async, version=terms.CURRENT_TERMS_VERSION)
    response = await _phone_sign_in(async_client, db_async, monkeypatch, user)
    assert response.status_code == 200, response.text
