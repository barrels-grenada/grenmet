"""#2892: the Janitor phone app's own app-scoped token reaches the cleaner routes.

No auth dependency is overridden: a real minted bearer token goes through
``get_cleaner_user``. The janitorial database is the migrated one from ``api``.
"""

from collections.abc import AsyncGenerator, Callable
from datetime import timedelta
from uuid import uuid4

import httpx
import pytest
from cryptography.fernet import Fernet
from fastapi.routing import APIRoute
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request

from src.auth import service as auth_service
from src.auth import totp
from src.auth.browser import get_browser_or_token_user
from src.auth.config import auth_settings
from src.auth.models import Permission, Role, User, UserRoleLink
from src.auth.models import Session as LoginSession
from src.auth.permissions import seed_permissions_and_roles_async
from src.auth.utils import create_access_token
from src.dependencies import get_db
from src.janitorial.dependencies import get_cleaner_user
from src.janitorial.work import problems_router
from src.janitorial.work.problems_router import remember_browser_account
from src.main import app
from src.rate_limit import account_address
from src.utils.datetime import utc_now
from tests.factories import make_user

from .test_portal_api import BASE

ROUTES = (f"{BASE}/me/visits", f"{BASE}/me/problems")


@pytest.fixture
async def real_auth(
    api: Callable[..., httpx.AsyncClient], db_async: AsyncSession
) -> AsyncGenerator[httpx.AsyncClient]:
    """The janitorial database from ``api`` with the real auth dependencies."""
    _ = db_async
    api()
    for dependency in (get_browser_or_token_user, get_cleaner_user, get_db):
        app.dependency_overrides.pop(dependency, None)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        yield client


async def _member(db: AsyncSession, role: str):
    await seed_permissions_and_roles_async(db)
    user = await make_user(db)
    role_id = await db.scalar(select(Role.id).where(Role.name == role))
    db.add(UserRoleLink(user_id=user.id, role_id=role_id))
    await db.commit()
    return user


def _bearer(user, app_name: str | None) -> dict[str, str]:
    token = create_access_token(user.id, timedelta(minutes=5), app=app_name)
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.parametrize("route", ROUTES)
async def test_a_janitor_app_token_reaches_the_cleaner_routes(
    real_auth: httpx.AsyncClient, db_async: AsyncSession, route: str
) -> None:
    user = await _member(db_async, "janitor-member")
    response = await real_auth.get(route, headers=_bearer(user, "janitor"))
    # Past authentication: the domain's own refusal (not janitorial.work) is a 403.
    assert response.status_code == 403, response.text


@pytest.mark.parametrize("app_name", ["salesbus", "events", "bookings"])
@pytest.mark.parametrize("route", ROUTES)
async def test_another_apps_token_is_refused(
    real_auth: httpx.AsyncClient, db_async: AsyncSession, route: str, app_name: str
) -> None:
    user = await _member(db_async, "janitor-member")
    response = await real_auth.get(route, headers=_bearer(user, app_name))
    assert response.status_code == 401, response.text


@pytest.mark.parametrize("route", ROUTES)
async def test_a_janitor_token_for_a_person_without_access_is_refused(
    real_auth: httpx.AsyncClient, db_async: AsyncSession, route: str
) -> None:
    await seed_permissions_and_roles_async(db_async)
    user = await make_user(db_async)
    response = await real_auth.get(route, headers=_bearer(user, "janitor"))
    assert response.status_code == 401, response.text


@pytest.mark.parametrize("route", ROUTES)
async def test_an_account_token_and_an_invalid_header_behave_as_before(
    real_auth: httpx.AsyncClient, db_async: AsyncSession, route: str
) -> None:
    user = await _member(db_async, "janitor-member")
    account = await real_auth.get(route, headers=_bearer(user, None))
    assert account.status_code == 403, account.text  # authenticated, no janitorial.work
    bad = await real_auth.get(route, headers={"Authorization": "Bearer not-a-token"})
    assert bad.status_code == 401, bad.text
    malformed = await real_auth.get(route, headers={"Authorization": "Basic abc"})
    assert malformed.status_code == 401, malformed.text


async def test_the_janitor_token_carries_the_roles_the_work_permission_needs(
    real_auth: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """With ``janitorial.work`` held, the request gets as far as the staff record."""
    user = await _member(db_async, "janitor-member")
    permission = await db_async.scalar(
        select(Permission).where(Permission.key == "janitorial.work")
    )
    assert permission is not None
    role = Role(name="cleaner-test-role", permissions=[permission])
    db_async.add(role)
    await db_async.flush()
    db_async.add(UserRoleLink(user_id=user.id, role_id=role.id))
    await db_async.commit()

    response = await real_auth.get(ROUTES[0], headers=_bearer(user, "janitor"))

    assert response.status_code == 403, response.text
    assert "staff" in response.json()["detail"].lower(), response.text


async def _session_token(
    db: AsyncSession, user, *, mfa: bool = False, minutes: int = 5
) -> tuple[str, LoginSession]:
    """A Janitor token tied to a real Janitor login session (it carries ``sid``)."""
    row = await db.get(User, user.id)
    assert row is not None
    stored, _ = await auth_service.create_session(
        session=db,
        user=row,
        app_name="janitor",
        enforce_approval=False,
        mfa_verified_at=utc_now() if mfa else None,
    )
    token, _ = auth_service.issue_access_token_for_user(
        user=row,
        expires_delta=timedelta(minutes=minutes),
        app="janitor",
        db_session=stored,
    )
    return token, stored


@pytest.mark.parametrize("route", ROUTES)
async def test_a_token_of_a_revoked_janitor_session_is_refused(
    real_auth: httpx.AsyncClient, db_async: AsyncSession, route: str
) -> None:
    user = await _member(db_async, "janitor-member")
    token, stored = await _session_token(db_async, user)
    headers = {"Authorization": f"Bearer {token}"}
    live = await real_auth.get(route, headers=headers)
    assert live.status_code == 403, live.text  # authenticated; no janitorial.work
    stored.revoked_at = utc_now()
    db_async.add(stored)
    await db_async.commit()
    ended = await real_auth.get(route, headers=headers)
    assert ended.status_code == 401, ended.text


@pytest.mark.parametrize("route", ROUTES)
async def test_an_expired_janitor_token_is_refused(
    real_auth: httpx.AsyncClient, db_async: AsyncSession, route: str
) -> None:
    user = await _member(db_async, "janitor-member")
    token = create_access_token(user.id, timedelta(minutes=-5), app="janitor")
    response = await real_auth.get(route, headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401, response.text


@pytest.mark.parametrize("route", ROUTES)
async def test_a_deactivated_cleaner_is_refused(
    real_auth: httpx.AsyncClient, db_async: AsyncSession, route: str
) -> None:
    user = await _member(db_async, "janitor-member")
    row = await db_async.get(User, user.id)
    assert row is not None
    row.is_active = False
    db_async.add(row)
    await db_async.commit()
    response = await real_auth.get(route, headers=_bearer(user, "janitor"))
    assert response.status_code == 401, response.text


@pytest.mark.parametrize("route", ROUTES)
async def test_a_privileged_account_needs_its_authenticator_on_a_cleaner_route(
    real_auth: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    route: str,
) -> None:
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )
    admin = await _member(db_async, "janitor-member")
    admin.is_superuser = True
    db_async.add(admin)
    await db_async.commit()
    plain, _ = await _session_token(db_async, admin, mfa=False)
    refused = await real_auth.get(route, headers={"Authorization": f"Bearer {plain}"})
    assert refused.status_code == 403, refused.text
    assert "mfa_enrolment_required" in refused.text

    row = await db_async.get(User, admin.id)
    assert row is not None
    row.totp_secret = totp.encrypt_secret(totp.generate_secret())
    row.totp_enabled = True
    await db_async.commit()
    # Enrolled, but this Janitor session never passed the authenticator.
    unverified, _ = await _session_token(db_async, admin, mfa=False)
    again = await real_auth.get(
        route, headers={"Authorization": f"Bearer {unverified}"}
    )
    assert again.status_code == 403, again.text
    assert "Sign in again with your authenticator" in again.json()["detail"]

    verified, _ = await _session_token(db_async, admin, mfa=True)
    passed = await real_auth.get(route, headers={"Authorization": f"Bearer {verified}"})
    # Past the gate: the domain's own refusal (no staff record), not the MFA one.
    assert passed.status_code == 403, passed.text
    assert "not on the active cleaning staff list" in passed.json()["detail"]
    assert "authenticator" not in passed.text.lower()
    assert "mfa_enrolment_required" not in passed.text


@pytest.mark.parametrize("route", ROUTES)
async def test_an_ordinary_cleaner_is_not_asked_for_an_authenticator(
    real_auth: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    route: str,
) -> None:
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    user = await _member(db_async, "janitor-member")
    token, _ = await _session_token(db_async, user, mfa=False)
    response = await real_auth.get(route, headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 403, response.text
    assert "authenticator" not in response.text.lower()


async def test_the_photo_link_limit_counts_each_account_separately() -> None:
    """Two accounts behind one visitor address get separate rate-limit buckets."""
    keys = []
    for _ in range(2):
        request = Request(
            {"type": "http", "headers": [], "client": ("10.0.0.9", 1), "state": {}}
        )
        await remember_browser_account(request, make_user_stub())
        keys.append(account_address(request))
    assert keys[0] != keys[1]
    assert all(key.startswith("account:") for key in keys)


def test_the_photo_link_route_registers_the_account_before_its_limit() -> None:
    route = next(
        r
        for r in problems_router.router.routes
        if isinstance(r, APIRoute) and r.path.endswith("/photos/{photo_id}/link")
    )
    assert remember_browser_account in {d.call for d in route.dependant.dependencies}


def make_user_stub() -> User:
    return User(id=uuid4(), email="a@example.test")
