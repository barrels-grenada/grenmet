"""Sign-in to the Janitor phone app (ADR-0079 decision 2, #2891).

``apps/pwa/janitor`` is browser-only, like Salesbus: an emailed code, no client
secret, sessions on the everyday session rule (#3757), and no self sign-up. The ``janitor-member``
role grants sign-in only; the janitorial keys and building grants stay separate.
"""

from datetime import timedelta

import pytest
from sqlalchemy import select

from src.auth import app_service, apps
from src.auth.models import Role, UserRoleLink
from src.auth.models import Session as LoginSession
from src.auth.permissions import DEFAULT_ROLES, seed_permissions_and_roles_async
from tests.factories import make_user

BASE = "/api/v1/auth/apps/janitor"
CODE = "424242"


@pytest.fixture(autouse=True)
def fixed_code(monkeypatch):
    monkeypatch.setattr(app_service, "new_code", lambda: CODE)


@pytest.fixture
async def roles(db_async):
    await seed_permissions_and_roles_async(db_async)


async def code_sign_in(client, email: str):
    await client.post(f"{BASE}/email-code/start", json={"email": email})
    return await client.post(
        f"{BASE}/email-code/verify", json={"email": email, "code": CODE}
    )


async def grant_janitor_member(db, user) -> None:
    role_id = await db.scalar(select(Role.id).where(Role.name == "janitor-member"))
    assert role_id is not None, "janitor-member was not seeded"
    db.add(UserRoleLink(user_id=user.id, role_id=role_id))
    await db.commit()


def test_janitor_is_a_browser_only_public_client_with_the_salesbus_safeguards():
    janitor = apps.get_app("janitor")
    assert janitor.scope == "app"
    assert janitor.methods == frozenset({"email_code"})
    assert janitor.self_signup is False
    assert janitor.sso is True
    assert janitor.public_client is True
    assert janitor.max_session_hours is None
    assert janitor.max_idle_minutes is None
    assert janitor.default_role == "janitor-member"
    assert janitor.access_permission == "app.janitor.access"
    assert janitor.url == "https://janitor.barrels.gd"


def test_the_janitor_role_grants_sign_in_and_nothing_else():
    _, keys = DEFAULT_ROLES["janitor-member"]
    assert keys == ("app.janitor.access",)


@pytest.mark.usefixtures("roles")
async def test_a_janitor_member_signs_in_with_an_emailed_code(async_client, db_async):
    user = await make_user(db_async)
    await grant_janitor_member(db_async, user)

    response = await code_sign_in(async_client, user.email)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["user"]["email"] == user.email
    row = await db_async.scalar(
        select(LoginSession).where(LoginSession.user_id == user.id)
    )
    assert row is not None
    assert row.app_name == "janitor"
    assert row.expires_at == row.signed_in_at + timedelta(days=30)


@pytest.mark.usefixtures("roles")
async def test_a_person_without_the_janitor_role_is_refused_and_gets_no_session(
    async_client, db_async
):
    user = await make_user(db_async)

    refused = await code_sign_in(async_client, user.email)

    assert refused.status_code == 403, refused.text
    assert (
        await db_async.scalars(
            select(LoginSession).where(LoginSession.user_id == user.id)
        )
    ).all() == []


@pytest.mark.usefixtures("roles")
async def test_an_enrolled_member_needs_the_authenticator_code_and_gets_no_session(
    async_client, db_async
):
    user = await make_user(db_async)
    user.totp_enabled = True
    db_async.add(user)
    await grant_janitor_member(db_async, user)

    refused = await code_sign_in(async_client, user.email)

    assert refused.status_code == 400, refused.text
    assert "Two-factor" in refused.json()["detail"]
    assert (
        await db_async.scalars(
            select(LoginSession).where(LoginSession.user_id == user.id)
        )
    ).all() == []
