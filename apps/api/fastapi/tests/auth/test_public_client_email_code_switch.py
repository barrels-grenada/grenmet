"""The phone apps' own email-code routes can be switched off (ADR-0086 step 5, #3777).

Default on, so nothing changes until the owner turns it off. Off: only public
clients (the phone apps) answer 410, before anything is issued, sent or spent.
Web apps with a server keep their routes, and the handoff is untouched.
"""

import pytest
from sqlalchemy import select

from src.auth import app_service, apps
from src.auth.config import auth_settings
from src.auth.modern_models import AuthChallenge
from tests.factories import make_user

PHONE_APPS = (
    "salesbus",
    "shopkeeper",
    "janitor",
    "bus",
    "ticketing",
)
# Phone apps with no sign-in method of their own: only auth.barrels.gd signs people in.
FRONT_DOOR_APPS: tuple[str, ...] = (
    # One key per line.
    "carpark",
)
CODE = "424242"


@pytest.fixture(autouse=True)
def fixed_code(monkeypatch):
    monkeypatch.setattr(app_service, "new_code", lambda: CODE)


def base(app: str) -> str:
    return f"/api/v1/auth/apps/{app}"


def test_the_phone_apps_are_the_public_clients():
    registered = {a.key for a in apps.all_apps() if a.public_client}
    assert registered == {*PHONE_APPS, *FRONT_DOOR_APPS}


def test_an_app_behind_the_front_door_has_no_method_of_its_own():
    for key in FRONT_DOOR_APPS:
        assert apps.get_app(key).methods == frozenset(), key


@pytest.mark.parametrize("app", PHONE_APPS)
@pytest.mark.usefixtures("db_async")
async def test_the_routes_answer_by_default(async_client, app):
    response = await async_client.post(
        f"{base(app)}/email-code/start", json={"email": "someone@example.com"}
    )
    assert response.status_code == 200


@pytest.mark.parametrize("app", PHONE_APPS)
async def test_off_a_phone_app_gets_410_on_both_routes(
    async_client, db_async, monkeypatch, app
):
    monkeypatch.setattr(auth_settings, "PUBLIC_CLIENT_EMAIL_CODE_ENABLED", False)

    start = await async_client.post(
        f"{base(app)}/email-code/start", json={"email": "someone@example.com"}
    )
    verify = await async_client.post(
        f"{base(app)}/email-code/verify",
        json={"email": "someone@example.com", "code": CODE},
    )

    for response in (start, verify):
        assert response.status_code == 410
        assert "has moved" in response.json()["detail"]
    # Nothing was issued: a refused call leaves no code behind.
    assert await db_async.scalar(select(AuthChallenge.token_hash)) is None


async def test_off_a_valid_code_cannot_be_redeemed_through_the_old_route(
    async_client, db_async, monkeypatch
):
    """A code issued while the routes were on is useless once they are off."""
    user = await make_user(db_async)
    await async_client.post(
        f"{base('salesbus')}/email-code/start", json={"email": user.email}
    )
    # The person exists, so a real code was issued.
    assert await db_async.scalar(select(AuthChallenge.token_hash)) is not None
    monkeypatch.setattr(auth_settings, "PUBLIC_CLIENT_EMAIL_CODE_ENABLED", False)

    response = await async_client.post(
        f"{base('salesbus')}/email-code/verify",
        json={"email": user.email, "code": CODE},
    )

    assert response.status_code == 410
    assert "session" not in response.json()


@pytest.mark.parametrize("app", PHONE_APPS)
async def test_off_a_known_person_gets_no_code_issued(
    async_client, db_async, monkeypatch, app
):
    user = await make_user(db_async)
    monkeypatch.setattr(auth_settings, "PUBLIC_CLIENT_EMAIL_CODE_ENABLED", False)

    response = await async_client.post(
        f"{base(app)}/email-code/start", json={"email": user.email}
    )

    assert response.status_code == 410
    assert await db_async.scalar(select(AuthChallenge.token_hash)) is None


@pytest.mark.usefixtures("db_async")
async def test_off_a_web_app_with_a_server_keeps_its_routes(async_client, monkeypatch):
    monkeypatch.setattr(auth_settings, "PUBLIC_CLIENT_EMAIL_CODE_ENABLED", False)

    response = await async_client.post(
        f"{base('events')}/email-code/start", json={"email": "someone@example.com"}
    )

    assert response.status_code == 200


@pytest.mark.usefixtures("db_async")
async def test_off_the_account_email_code_sign_in_is_untouched(
    async_client, monkeypatch
):
    monkeypatch.setattr(auth_settings, "PUBLIC_CLIENT_EMAIL_CODE_ENABLED", False)

    response = await async_client.post(
        "/api/v1/auth/email-code/start", json={"email": "someone@example.com"}
    )

    assert response.status_code == 200
