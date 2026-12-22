"""Changing where deposits go needs a fresh "Confirm it's you" (#3618).

``PUT /org/profile`` that would change a payment field (``changes_payment_settings``)
needs the key (#3600) and a proof on the request's own session within
``AUTH_STEP_UP_MAX_AGE_MINUTES``. Public fields and re-sent unchanged values do not.
"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pyotp
import pytest
from fakeredis import FakeAsyncRedis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as auth_service
from src.auth.config import auth_settings
from src.auth.eligibility import is_eligible_for_app
from src.auth.lockout import factor_lockout, login_address_lockout, login_lockout
from src.auth.models import Role, User
from src.auth.permissions import seed_permissions_and_roles_async
from tests.bookings.test_profile_payment_settings_key import SENSITIVE_CHANGES, _body
from tests.bookings.test_setup_action_keys import _setup
from tests.factories import assign_role
from tests.totp_codes import wrong_authenticator_code

pytestmark = pytest.mark.real_payment_confirmation

PROFILE = "/api/v1/bookings/org/profile"


async def _studio_session(
    db: AsyncSession,
    user: User,
    org_id: str,
    *,
    confirmed_ago: timedelta | None,
    app: str = "bookings",
    eligible: bool = True,
) -> dict[str, str]:
    """A Bookings app session; ``confirmed_ago`` stamps its "Confirm it's you".

    The token carries the ``app`` claim the Studio's real tokens carry: without it
    every allow-list admits the token and a locked-out route would go unseen. The
    person holds ``app.bookings.access`` (the ``bookings-member`` role), as every real
    Studio user does, unless ``eligible`` is False."""
    if eligible and not await is_eligible_for_app(
        session=db, user=user, app_key="bookings"
    ):
        await seed_permissions_and_roles_async(db)
        role = await db.scalar(select(Role).where(Role.name == "bookings-member"))
        assert role is not None
        await assign_role(db, user=user, role=role)
    db_session, _ = await auth_service.create_session(
        session=db,
        user=user,
        client_type="web",
        app_name=app,
        enforce_approval=False,
    )
    if confirmed_ago is not None:
        db_session.identity_confirmed_at = datetime.now(UTC) - confirmed_ago
        db.add(db_session)
        await db.commit()
    token, _ = auth_service.issue_access_token_for_user(
        user=user,
        expires_delta=auth_service.get_session_access_token_expires_delta(),
        db_session=db_session,
        app=app,
    )
    return {"Authorization": f"Bearer {token}", "X-Barrels-Organisation": org_id}


async def _create_profile(
    client: httpx.AsyncClient, setup: dict[str, Any], body: dict[str, Any]
) -> None:
    headers = await _studio_session(
        setup["_db"], setup["admin"], setup["org"].id, confirmed_ago=timedelta(0)
    )
    response = await client.put(PROFILE, headers=headers, json=body)
    assert response.status_code == 200, response.text


async def _studio(db: AsyncSession, client: httpx.AsyncClient):
    setup = await _setup(db)
    setup["_db"] = db
    body = _body()
    await _create_profile(client, setup, body)
    return setup, body


@pytest.mark.parametrize("field", list(SENSITIVE_CHANGES))
async def test_an_unconfirmed_session_cannot_change_a_payment_field(
    async_client: httpx.AsyncClient, db_async: AsyncSession, field: str
) -> None:
    setup, body = await _studio(db_async, async_client)
    headers = await _studio_session(
        db_async, setup["admin"], setup["org"].id, confirmed_ago=None
    )
    response = await async_client.put(
        PROFILE, headers=headers, json=body | SENSITIVE_CHANGES[field]
    )
    assert response.status_code == 403, field
    assert response.json()["code"] == "recent_sign_in_required"


async def test_a_confirmed_session_changes_a_payment_field(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup, body = await _studio(db_async, async_client)
    headers = await _studio_session(
        db_async, setup["admin"], setup["org"].id, confirmed_ago=timedelta(minutes=1)
    )
    response = await async_client.put(
        PROFILE, headers=headers, json=body | {"notify_email": "owner@example.com"}
    )
    assert response.status_code == 200, response.text


async def test_a_stale_confirmation_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup, body = await _studio(db_async, async_client)
    stale = timedelta(minutes=auth_settings.AUTH_STEP_UP_MAX_AGE_MINUTES + 1)
    headers = await _studio_session(
        db_async, setup["admin"], setup["org"].id, confirmed_ago=stale
    )
    response = await async_client.put(
        PROFILE, headers=headers, json=body | {"notify_email": "owner@example.com"}
    )
    assert response.status_code == 403
    assert response.json()["code"] == "recent_sign_in_required"


async def test_a_token_without_a_session_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    from tests.organisations.support import headers_for

    setup, body = await _studio(db_async, async_client)
    response = await async_client.put(
        PROFILE,
        headers=headers_for(setup["admin"], setup["org"].id),
        json=body | {"notify_email": "owner@example.com"},
    )
    assert response.status_code == 403
    assert response.json()["code"] == "recent_sign_in_required"


async def test_public_fields_and_unchanged_values_need_no_confirmation(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup, body = await _studio(db_async, async_client)
    headers = await _studio_session(
        db_async, setup["admin"], setup["org"].id, confirmed_ago=None
    )
    response = await async_client.put(
        PROFILE,
        headers=headers,
        json=body | {"display_name": f"Renamed {uuid.uuid4().hex[:4]}"},
    )
    assert response.status_code == 200, response.text


async def test_a_confirmation_does_not_replace_the_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    from tests.bookings.test_setup_action_keys import _grant

    setup, body = await _studio(db_async, async_client)
    await _grant(
        db_async,
        setup["org"],
        setup["owner"],
        setup["member"],
        "bookings-profile-update",
    )
    headers = await _studio_session(
        db_async, setup["member"], setup["org"].id, confirmed_ago=timedelta(0)
    )
    response = await async_client.put(
        PROFILE, headers=headers, json=body | {"notify_email": "owner@example.com"}
    )
    assert response.status_code == 403
    assert response.json().get("code") != "recent_sign_in_required"


CONFIRM = "/api/v1/auth/users/me/confirm"
SECURITY = "/api/v1/auth/users/me/security"
PASSWORD = "password123"


@pytest.fixture
def in_memory_lockouts(monkeypatch: pytest.MonkeyPatch) -> None:
    """Lockouts are off without Redis (CI has none), so give each test its own."""
    for lock in (login_lockout, login_address_lockout, factor_lockout):
        monkeypatch.setattr(lock, "_client", FakeAsyncRedis(decode_responses=True))
        monkeypatch.setattr(lock, "_enabled", True)


async def test_a_studio_session_confirms_itself_then_saves_end_to_end(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    in_memory_lockouts: None,
) -> None:
    """The whole path with a real ``app="bookings"`` session: no stub of
    ``require_payment_settings_confirmation`` (``real_payment_confirmation``), the
    real confirm routes, then the save. The suite's default bypass hid that these
    routes refused every app but ``account``."""
    _ = in_memory_lockouts
    setup, body = await _studio(db_async, async_client)
    headers = await _studio_session(
        db_async, setup["admin"], setup["org"].id, confirmed_ago=None
    )
    change = body | {"notify_email": "owner@example.com"}
    assert (
        await async_client.put(PROFILE, headers=headers, json=change)
    ).status_code == 403

    # What the dialog calls, in order, with the same Studio token.
    assert (await async_client.get(SECURITY, headers=headers)).status_code == 200
    wrong = await async_client.post(
        CONFIRM, headers=headers, json={"password": "wrong-guess-1"}
    )
    assert wrong.status_code == 400
    right = await async_client.post(
        CONFIRM, headers=headers, json={"password": PASSWORD}
    )
    assert right.status_code == 200, right.text

    saved = await async_client.put(PROFILE, headers=headers, json=change)
    assert saved.status_code == 200, saved.text


async def test_the_factor_lockout_is_per_account_across_apps(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    in_memory_lockouts: None,
) -> None:
    """Wrong authenticator codes sent from the Studio lock the account everywhere:
    the account app's session is refused with 429 afterwards, right code or not."""
    _ = in_memory_lockouts
    setup = await _setup(db_async)
    user = setup["admin"]
    user.totp_enabled = True
    secret = pyotp.random_base32()
    user.totp_secret = secret
    db_async.add(user)
    await db_async.commit()
    studio = await _studio_session(db_async, user, setup["org"].id, confirmed_ago=None)
    wrong = wrong_authenticator_code(secret)

    codes = [
        (
            await async_client.post(
                CONFIRM,
                headers=studio,
                json={"password": PASSWORD, "code": wrong},
            )
        ).status_code
        for _ in range(auth_settings.LOGIN_MAX_FAILED_ATTEMPTS + 1)
    ]
    assert codes[0] == 400
    assert codes[-1] == 429

    member = await db_async.scalar(select(Role).where(Role.name == "account-member"))
    assert member is not None
    await assign_role(db_async, user=user, role=member)
    account_session, _ = await auth_service.create_session(
        session=db_async,
        user=user,
        client_type="web",
        app_name="account",
        enforce_approval=False,
    )
    token, _ = auth_service.issue_access_token_for_user(
        user=user,
        expires_delta=auth_service.get_session_access_token_expires_delta(),
        db_session=account_session,
        app="account",
    )
    right = await async_client.post(
        CONFIRM,
        headers={"Authorization": f"Bearer {token}"},
        json={"password": PASSWORD, "code": pyotp.TOTP(user.totp_secret).now()},
    )
    assert right.status_code == 429


CONFIRM_CODE = "/api/v1/auth/users/me/confirm/code"
SERVICES = "/api/v1/bookings/org/services"


def _claim(headers: dict[str, str]) -> str:
    import jwt

    token = headers["Authorization"].removeprefix("Bearer ")
    return str(jwt.decode(token, options={"verify_signature": False}).get("app"))


async def test_the_studio_token_carries_the_bookings_claim(
    db_async: AsyncSession,
) -> None:
    setup = await _setup(db_async)
    headers = await _studio_session(
        db_async, setup["admin"], setup["org"].id, confirmed_ago=None
    )
    assert _claim(headers) == "bookings"


async def test_a_bookings_token_reaches_the_three_routes_when_eligible(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    in_memory_lockouts: None,
) -> None:
    _ = in_memory_lockouts
    setup = await _setup(db_async)
    headers = await _studio_session(
        db_async, setup["admin"], setup["org"].id, confirmed_ago=None
    )
    assert (await async_client.get(SECURITY, headers=headers)).status_code == 200
    # A password account is told to use its password (400), not refused (401).
    assert (await async_client.post(CONFIRM_CODE, headers=headers)).status_code == 400
    assert (
        await async_client.post(CONFIRM, headers=headers, json={})
    ).status_code == 400


async def test_an_ineligible_person_with_a_bookings_token_gets_401(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    from tests.factories import make_user

    outsider = await make_user(db_async)
    headers = await _studio_session(
        db_async,
        outsider,
        str(uuid.uuid4()),
        confirmed_ago=None,
        eligible=False,
    )
    assert (await async_client.get(SECURITY, headers=headers)).status_code == 401
    assert (await async_client.post(CONFIRM_CODE, headers=headers)).status_code == 401
    assert (
        await async_client.post(CONFIRM, headers=headers, json={})
    ).status_code == 401


async def test_another_apps_token_is_refused_on_the_three_routes(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup = await _setup(db_async)
    headers = await _studio_session(
        db_async, setup["admin"], setup["org"].id, confirmed_ago=None, app="events"
    )
    assert _claim(headers) == "events"
    assert (await async_client.get(SECURITY, headers=headers)).status_code == 401
    assert (await async_client.post(CONFIRM_CODE, headers=headers)).status_code == 401
    assert (
        await async_client.post(CONFIRM, headers=headers, json={})
    ).status_code == 401


async def test_a_studio_session_reads_only_the_minimal_security_view(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup = await _setup(db_async)
    user = setup["admin"]
    user.totp_enabled = True
    db_async.add(user)
    await db_async.commit()
    studio = await _studio_session(db_async, user, setup["org"].id, confirmed_ago=None)
    view = (await async_client.get(SECURITY, headers=studio)).json()
    assert view["has_password"] is True
    assert view["totp_enabled"] is True
    assert view["sessions"] == []
    assert view["recovery_codes_remaining"] == 0
    assert view["privileged_mfa_required"] is False


async def _service_id(client: httpx.AsyncClient, setup: dict[str, Any]) -> str:
    headers = await _studio_session(
        setup["_db"], setup["admin"], setup["org"].id, confirmed_ago=timedelta(0)
    )
    made = await client.post(
        SERVICES,
        headers=headers,
        json={"name": "Cut", "duration_min": 30, "price_minor": 5000},
    )
    assert made.status_code == 201, made.text
    return made.json()["id"]


async def test_a_service_deposit_needs_a_confirmation_on_create(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup, _ = await _studio(db_async, async_client)
    new = {"name": "Dye", "duration_min": 30, "price_minor": 5000}
    plain = await _studio_session(
        db_async, setup["admin"], setup["org"].id, confirmed_ago=None
    )
    assert (
        await async_client.post(SERVICES, headers=plain, json=new)
    ).status_code == 201
    for change in ({"deposit_minor": 1000}, {"new_clients_only": True}):
        refused = await async_client.post(SERVICES, headers=plain, json=new | change)
        assert refused.status_code == 403, change
        assert refused.json()["code"] == "recent_sign_in_required"
    confirmed = await _studio_session(
        db_async, setup["admin"], setup["org"].id, confirmed_ago=timedelta(minutes=1)
    )
    ok = await async_client.post(
        SERVICES, headers=confirmed, json=new | {"deposit_minor": 1000}
    )
    assert ok.status_code == 201, ok.text


async def test_a_service_deposit_needs_a_confirmation_on_update(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup, _ = await _studio(db_async, async_client)
    service_id = await _service_id(async_client, setup)
    url = f"{SERVICES}/{service_id}"
    plain = await _studio_session(
        db_async, setup["admin"], setup["org"].id, confirmed_ago=None
    )
    price = await async_client.patch(url, headers=plain, json={"price_minor": 6000})
    assert price.status_code == 200, price.text
    for change in ({"deposit_minor": 1000}, {"new_clients_only": True}):
        refused = await async_client.patch(url, headers=plain, json=change)
        assert refused.status_code == 403, change
        assert refused.json()["code"] == "recent_sign_in_required"
    confirmed = await _studio_session(
        db_async, setup["admin"], setup["org"].id, confirmed_ago=timedelta(minutes=1)
    )
    ok = await async_client.patch(url, headers=confirmed, json={"deposit_minor": 1000})
    assert ok.status_code == 200, ok.text
    # Re-sending the stored value changes nothing, so it needs no proof.
    same = await async_client.patch(url, headers=plain, json={"deposit_minor": 1000})
    assert same.status_code == 200, same.text


async def test_the_refusal_names_the_configured_window(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(auth_settings, "AUTH_STEP_UP_MAX_AGE_MINUTES", 7)
    setup, body = await _studio(db_async, async_client)
    headers = await _studio_session(
        db_async, setup["admin"], setup["org"].id, confirmed_ago=None
    )
    response = await async_client.put(
        PROFILE, headers=headers, json=body | {"notify_email": "owner@example.com"}
    )
    assert response.status_code == 403
    assert "last 7 minutes" in response.text
