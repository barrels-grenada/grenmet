"""The my-apps shelf route (ADR-0072 decision 5, #2542).

``GET /api/v1/auth/apps/{app}/me/apps`` answers an app's own bearer token with the
app keys of the signed-in person only: self-service apps with an open connection,
and staff or admin-granted apps the person can use now. Never another person's
rows, never token or session material, never the account app itself.
"""

from datetime import timedelta

import pytest
from pydantic import SecretStr
from sqlalchemy import select

from src.auth import app_service, service
from src.auth.apps import get_app
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.utils import create_access_token, get_password_hash
from src.rate_limit import limiter
from src.utils.datetime import utc_now

STAFF_TOOLS = {"gaa-admin", "cap", "ops", "hr"}
#: Settings prefixes of the apps these tests need on single sign-on.
SSO_APPS = (
    "BOOKINGS",
    "EVENTS",
    "WEATHER",
    "BARRELS_ADMIN",
    "GAA_ADMIN",
    "CAP",
    "OPS",
    "HR",
)


@pytest.fixture
async def seeded(monkeypatch, db_async):
    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db_async)
    # Only single sign-on apps (a configured client secret) are listed, as on the
    # account page; give the apps these tests use one.
    for app in SSO_APPS:
        monkeypatch.setattr(
            auth_settings, f"{app}_SSO_CLIENT_SECRET", SecretStr("shelf-secret")
        )


def _url(app_key: str) -> str:
    return f"/api/v1/auth/apps/{app_key}/me/apps"


async def _person(db_async, email: str, *, staff: bool = False) -> User:
    user = User(
        email=email,
        username=email.split("@", 1)[0],
        first_name="Shelf",
        last_name="Person",
        hashed_password=get_password_hash("Shelf-password-123!"),
        email_verified_at=utc_now(),
        # Residents never pass the staff gate; an approved staff account does.
        registration_pending=not staff,
    )
    db_async.add(user)
    await db_async.commit()
    return user


async def _connect(db_async, user: User, *app_keys: str) -> None:
    for key in app_keys:
        await app_service.ensure_member(db_async, user, get_app(key), source="store")


async def _token(db_async, user: User, app_key: str | None) -> tuple[str, str]:
    """An access token for ``app_key`` (None: an account session) and its secret."""
    stored, secret = await service.create_session(
        session=db_async, user=user, app_name=app_key, enforce_approval=False
    )
    token, _ = service.issue_access_token_for_user(
        user=user, db_session=stored, app=app_key
    )
    return token, secret


async def _shelf(async_client, app_key: str, token: str | None):
    headers = {} if token is None else {"Authorization": f"Bearer {token}"}
    return await async_client.get(_url(app_key), headers=headers)


@pytest.mark.asyncio
async def test_a_bookings_token_gets_the_persons_connected_app_keys(
    async_client, db_async, seeded
):
    _ = seeded
    user = await _person(db_async, "shelf-resident@example.com")
    await _connect(db_async, user, "bookings", "events")
    token, _ = await _token(db_async, user, "bookings")

    response = await _shelf(async_client, "bookings", token)

    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {"app_keys"}
    assert set(body["app_keys"]) == {"bookings", "events"}
    # The account app is the Barrels ID link, not a shelf entry.
    assert "account" not in body["app_keys"]


@pytest.mark.asyncio
async def test_an_events_token_on_the_bookings_path_is_401(
    async_client, db_async, seeded
):
    _ = seeded
    user = await _person(db_async, "shelf-events@example.com")
    await _connect(db_async, user, "bookings", "events")
    token, _ = await _token(db_async, user, "events")

    response = await _shelf(async_client, "bookings", token)

    assert response.status_code == 401


@pytest.mark.asyncio
async def test_no_session_is_401(async_client, db_async, seeded):
    _ = (db_async, seeded)
    assert (await _shelf(async_client, "bookings", None)).status_code == 401


@pytest.mark.asyncio
async def test_an_account_session_token_without_an_app_claim_is_401(
    async_client, db_async, seeded
):
    _ = seeded
    user = await _person(db_async, "shelf-account@example.com")
    await _connect(db_async, user, "bookings")
    token, _ = await _token(db_async, user, None)

    assert (await _shelf(async_client, "bookings", token)).status_code == 401


@pytest.mark.asyncio
async def test_a_revoked_session_is_401(async_client, db_async, seeded):
    _ = seeded
    user = await _person(db_async, "shelf-revoked@example.com")
    await _connect(db_async, user, "bookings")
    token, secret = await _token(db_async, user, "bookings")
    stored = await service.get_active_session_by_secret(
        session=db_async, session_secret=secret
    )
    assert stored is not None
    await service.revoke_session(session=db_async, db_session=stored)

    assert (await _shelf(async_client, "bookings", token)).status_code == 401


@pytest.mark.asyncio
async def test_an_expired_token_is_401(async_client, db_async, seeded):
    _ = seeded
    user = await _person(db_async, "shelf-expired@example.com")
    await _connect(db_async, user, "bookings")
    expired = create_access_token(
        str(user.id), expires_delta=timedelta(seconds=-5), app="bookings"
    )

    assert (await _shelf(async_client, "bookings", expired)).status_code == 401


@pytest.mark.asyncio
async def test_lists_only_the_signed_in_persons_own_connections(
    async_client, db_async, seeded
):
    _ = seeded
    me = await _person(db_async, "shelf-me@example.com")
    other = await _person(db_async, "shelf-other@example.com")
    await _connect(db_async, me, "bookings")
    await _connect(db_async, other, "bookings", "events", "weather")
    token, _ = await _token(db_async, me, "bookings")

    response = await _shelf(async_client, "bookings", token)

    assert response.status_code == 200, response.text
    assert response.json()["app_keys"] == ["bookings"]


@pytest.mark.asyncio
async def test_a_left_app_is_not_on_the_shelf(async_client, db_async, seeded):
    _ = seeded
    user = await _person(db_async, "shelf-left@example.com")
    await _connect(db_async, user, "bookings", "events")
    account_secret = (
        await service.create_session(
            session=db_async, user=user, app_name="auth", enforce_approval=False
        )
    )[1]
    left = await async_client.post(
        "/api/v1/auth/account/apps/events/leave",
        json={"session_token": account_secret},
    )
    assert left.status_code == 200, left.text
    token, _ = await _token(db_async, user, "bookings")

    response = await _shelf(async_client, "bookings", token)

    assert response.json()["app_keys"] == ["bookings"]


@pytest.mark.asyncio
async def test_staff_tools_show_only_when_the_person_can_use_them(
    async_client, db_async, seeded
):
    _ = seeded
    resident = await _person(db_async, "shelf-plain@example.com")
    staffer = await _person(db_async, "shelf-staff@example.com", staff=True)
    for user in (resident, staffer):
        await _connect(db_async, user, "bookings")

    resident_keys = set(
        (
            await _shelf(
                async_client,
                "bookings",
                (await _token(db_async, resident, "bookings"))[0],
            )
        ).json()["app_keys"]
    )
    staff_keys = set(
        (
            await _shelf(
                async_client,
                "bookings",
                (await _token(db_async, staffer, "bookings"))[0],
            )
        ).json()["app_keys"]
    )

    assert resident_keys == {"bookings"}
    assert staff_keys == {"bookings", *STAFF_TOOLS}
    # Superuser-only tools stay off for anyone who is not a superuser.
    assert "barrels-admin" not in staff_keys


@pytest.mark.asyncio
async def test_the_response_carries_no_token_or_session_material(
    async_client, db_async, seeded
):
    _ = seeded
    user = await _person(db_async, "shelf-secret@example.com")
    await _connect(db_async, user, "bookings")
    token, secret = await _token(db_async, user, "bookings")
    stored = await db_async.scalar(
        select(User.hashed_password).where(User.id == user.id)
    )

    response = await _shelf(async_client, "bookings", token)

    text = response.text
    assert response.status_code == 200, text
    for material in (token, secret, str(user.id), user.email, stored):
        assert material is not None
        assert material not in text


@pytest.mark.asyncio
async def test_the_shelf_is_rate_limited_at_60_a_minute(
    async_client, db_async, seeded, monkeypatch, patch_limiter_hit
):
    """Each call checks access to every app, so it carries its own limit (#2542)."""
    _ = seeded
    user = await _person(db_async, "shelf-limited@example.com")
    await _connect(db_async, user, "bookings")
    token, _ = await _token(db_async, user, "bookings")
    monkeypatch.setattr(limiter, "enabled", True)
    seen: list[str] = []
    allowed = True

    def hit(item, *_args, **_kwargs) -> bool:
        seen.append(str(item))
        return allowed

    patch_limiter_hit(hit)

    assert (await _shelf(async_client, "bookings", token)).status_code == 200
    assert "60 per 1 minute" in seen

    allowed = False
    refused = await _shelf(async_client, "bookings", token)

    assert refused.status_code == 429
