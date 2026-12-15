"""Staff routes check the account session's sign-in time themselves (#3842, ADR-0086).

A copied account-session cookie can be refreshed into an access token with no
``app`` claim. Staff tools only open through a handoff that needs a sign-in in the
last 10 minutes, so staff routes (``CurrentUser``) must not accept that refreshed
token as a way around it: an account session counts there only while its
credential check (``signed_in_at``, carried through every refresh) is that recent.
A staff app's own session was fresh at its handoff and is unaffected, and so are
the self-service routes about the caller's own account.
"""

from datetime import timedelta

import pytest

from src.auth import service
from src.auth.apps import FRESH_LOGIN_REQUIRED_CODE, FRESH_LOGIN_SECONDS
from src.auth.config import auth_settings
from src.auth.models import Session as LoginSession
from src.utils.datetime import utc_now
from tests.factories import make_user

STAFF_ME = "/api/v1/auth/staff/me"
OWN_ACCOUNT = "/api/v1/auth/users/me"


BROWSER_SESSION = "/api/v1/auth/browser/session"
REFRESH = "/api/v1/auth/sessions/access-token"


async def _session(
    db_async, *, app_name: str | None, signed_in_minutes_ago: float
) -> tuple[LoginSession, str]:
    """A session of ``app_name`` whose credential was presented that long ago."""
    user = await make_user(db_async)
    signed_in_at = utc_now() - timedelta(minutes=signed_in_minutes_ago)
    return await service.create_session(
        session=db_async,
        user=user,
        app_name=app_name,
        enforce_approval=False,
        signed_in_at=signed_in_at,
    )


async def _token(
    db_async, *, app_name: str | None, signed_in_minutes_ago: float
) -> tuple[LoginSession, dict[str, str]]:
    """A session of ``app_name`` whose credential was presented that long ago,
    and an access token refreshed from it (a refresh keeps ``signed_in_at``)."""
    user = await make_user(db_async)
    signed_in_at = utc_now() - timedelta(minutes=signed_in_minutes_ago)
    stored, _ = await service.create_session(
        session=db_async,
        user=user,
        app_name=app_name,
        enforce_approval=False,
        signed_in_at=signed_in_at,
    )
    token, _ = service.issue_access_token_for_user(user=user, db_session=stored)
    return stored, {"Authorization": f"Bearer {token}"}


@pytest.mark.asyncio
@pytest.mark.parametrize("app_name", ["auth", None, "weather-portal"])
async def test_an_old_account_session_is_refused_on_a_staff_route(
    async_client, db_async, app_name
):
    """The hub session ("auth"), a password session (no app) and a free-form name are
    all account sessions: a refreshed token from an old sign-in is refused."""
    _, headers = await _token(db_async, app_name=app_name, signed_in_minutes_ago=11)

    response = await async_client.get(STAFF_ME, headers=headers)

    assert response.status_code == 403, response.text
    assert response.json()["code"] == FRESH_LOGIN_REQUIRED_CODE


@pytest.mark.asyncio
async def test_a_recent_account_session_still_reaches_a_staff_route(
    async_client, db_async
):
    _, headers = await _token(db_async, app_name="auth", signed_in_minutes_ago=9)

    response = await async_client.get(STAFF_ME, headers=headers)

    assert response.status_code == 200, response.text


@pytest.mark.asyncio
async def test_the_window_is_the_staff_handoff_window():
    assert FRESH_LOGIN_SECONDS == 600


@pytest.mark.asyncio
@pytest.mark.parametrize("app_name", ["hr", "gaa-admin", "barrels-admin", "cap"])
async def test_a_staff_app_session_keeps_working_long_after_its_handoff(
    async_client, db_async, app_name
):
    """The staff tool's own session was minted by a handoff that checked the sign-in
    time; it lives its normal length after that."""
    _, headers = await _token(db_async, app_name=app_name, signed_in_minutes_ago=120)

    response = await async_client.get(STAFF_ME, headers=headers)

    assert response.status_code == 200, response.text


@pytest.mark.asyncio
async def test_an_old_account_session_still_reaches_its_own_account_routes(
    async_client, db_async
):
    """auth.barrels.gd keeps working on a long-lived account session."""
    _, headers = await _token(db_async, app_name="auth", signed_in_minutes_ago=120)

    response = await async_client.get(OWN_ACCOUNT, headers=headers)

    assert response.status_code == 200, response.text


@pytest.mark.asyncio
async def test_without_signed_in_at_the_session_start_is_the_sign_in(
    async_client, db_async
):
    """Rows from before ``signed_in_at`` existed fall back to ``created_at``."""
    stored, headers = await _token(db_async, app_name="auth", signed_in_minutes_ago=0)
    stored.signed_in_at = None
    stored.created_at = utc_now() - timedelta(minutes=30)
    db_async.add(stored)
    await db_async.commit()

    response = await async_client.get(STAFF_ME, headers=headers)

    assert response.status_code == 403, response.text
    assert response.json()["code"] == FRESH_LOGIN_REQUIRED_CODE


@pytest.mark.asyncio
async def test_a_copied_account_secret_refreshed_into_a_token_is_refused(
    async_client, db_async
):
    """The reported path: the session secret is exchanged at the refresh route
    (which still answers) and the new token is sent to a staff route."""
    _, secret = await _session(db_async, app_name="auth", signed_in_minutes_ago=11)

    refreshed = await async_client.post(REFRESH, json={"session_token": secret})
    assert refreshed.status_code == 200, refreshed.text
    token = refreshed.json()["access_token"]
    response = await async_client.get(
        STAFF_ME, headers={"Authorization": f"Bearer {token}"}
    )

    assert response.status_code == 403, response.text
    assert response.json()["code"] == FRESH_LOGIN_REQUIRED_CODE


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("app_name", "minutes", "status"),
    [
        ("auth", 11, 403),
        (None, 11, 403),
        ("auth", 9, 200),
        ("gaa-admin", 120, 200),
    ],
)
async def test_the_browser_cookie_path_applies_the_same_rule(
    async_client, db_async, app_name, minutes, status
):
    """A copied account secret sent as the browser cookie is refused once its
    sign-in is old; GAA Admin's cookie holds its own staff session and keeps
    working for the session's normal length."""
    _, secret = await _session(
        db_async, app_name=app_name, signed_in_minutes_ago=minutes
    )
    async_client.cookies.set(auth_settings.BROWSER_SESSION_COOKIE_NAME, secret)

    response = await async_client.get(BROWSER_SESSION)

    assert response.status_code == status, response.text
    if status == 403:
        assert response.json()["code"] == FRESH_LOGIN_REQUIRED_CODE
