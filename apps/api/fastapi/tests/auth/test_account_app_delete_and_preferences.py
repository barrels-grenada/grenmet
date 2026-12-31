"""Delete my account and notification preferences from account.barrels.gd (#2272).

The account app's own session may read and change the person's notification
preferences and delete the person's own account. Every other app's session stays
refused (401), the privileged-MFA gate still applies, and the deletion keeps its
rules: anonymised, refused while employed.
"""

from datetime import timedelta

import pytest
from sqlalchemy import update

from src.auth import service
from src.auth.account_security import RECENT_SIGN_IN_REQUIRED_CODE
from src.auth.config import auth_settings
from src.auth.models import Session as LoginSession
from src.auth.models import User
from src.auth.user_queries import get_user_by_email
from src.auth.utils import create_access_token, get_password_hash
from src.utils.datetime import utc_now

APPS = "/api/v1/auth/account/apps"
ME = "/api/v1/auth/users/me"
PREFERENCES = "/api/v1/notifications/preferences"


async def _session(db_async, app_name: str, *, email: str) -> str:
    user = User(
        email=email,
        username=email.split("@", 1)[0],
        first_name="Resident",
        last_name="Person",
        hashed_password=get_password_hash("Resident-password-123!"),
        email_verified_at=utc_now(),
        is_active=True,
    )
    db_async.add(user)
    await db_async.commit()
    _, secret = await service.create_session(
        session=db_async, user=user, app_name=app_name
    )
    return secret


async def _direct_token(db_async, secret: str, app: str) -> dict[str, str]:
    """A token for this session with the given app claim, without the exchange."""
    row = await service.get_active_session_by_secret(
        session=db_async, session_secret=secret
    )
    assert row is not None
    token = create_access_token(
        str(row.user_id),
        expires_delta=timedelta(minutes=5),
        app=app,
        session_id=str(row.id),
    )
    return {"Authorization": f"Bearer {token}"}


async def _account_headers(async_client, db_async, email: str) -> dict[str, str]:
    """An account-app session that holds the account app's role."""
    secret = await _session(db_async, "account", email=email)
    joined = await async_client.post(
        f"{APPS}/account/join", json={"session_token": secret}
    )
    assert joined.status_code == 200, joined.text
    return await _direct_token(db_async, secret, "account")


@pytest.fixture
async def seeded(db_async):
    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db_async)


@pytest.mark.asyncio
async def test_account_app_reads_and_changes_notification_preferences(
    async_client, db_async, seeded
):
    _ = seeded
    headers = await _account_headers(async_client, db_async, "prefs@example.com")
    listed = await async_client.get(PREFERENCES, headers=headers)
    assert listed.status_code == 200, listed.text
    mutable = [row for row in listed.json() if row["email_mutable"]]
    assert mutable, "the catalogue has at least one email a person may turn off"
    key = mutable[0]["event_key"]

    changed = await async_client.put(
        PREFERENCES,
        headers=headers,
        json=[{"event_key": key, "email_enabled": False}],
    )
    assert changed.status_code == 200, changed.text
    row = next(item for item in changed.json() if item["event_key"] == key)
    assert row["email_enabled"] is False


@pytest.mark.asyncio
async def test_account_app_cannot_mute_an_urgent_bell(async_client, db_async, seeded):
    from tests.factories import make_department, make_employee

    _ = seeded
    headers = await _account_headers(async_client, db_async, "urgent@example.com")
    # Urgent notifications are GMS staff ones; since #2362 only people who can
    # receive a notification see it, so this person works in a GMS department.
    user = await get_user_by_email(session=db_async, email="urgent@example.com")
    assert user is not None
    await make_department(db_async, "gms")
    await make_employee(db_async, user=user, department_id="gms")
    listed = (await async_client.get(PREFERENCES, headers=headers)).json()
    urgent = [row for row in listed if not row["bell_mutable"]]
    assert urgent, "the catalogue registers at least one urgent notification"
    response = await async_client.put(
        PREFERENCES,
        headers=headers,
        json=[{"event_key": urgent[0]["event_key"], "bell_enabled": False}],
    )
    assert response.status_code == 400


@pytest.mark.asyncio
@pytest.mark.usefixtures("deletes_at_once")
async def test_account_app_deletes_its_own_account(async_client, db_async, seeded):
    _ = seeded
    email = "leaver@example.com"
    headers = await _account_headers(async_client, db_async, email)
    response = await async_client.request(
        "DELETE", ME, headers=headers, json={"erase_business_contacts": True}
    )
    assert response.status_code == 200, response.text

    # The address is gone from the account and the token no longer works.
    assert await get_user_by_email(session=db_async, email=email) is None
    again = await async_client.get(ME, headers=headers)
    assert again.status_code == 401


@pytest.mark.asyncio
async def test_account_app_delete_needs_no_body(async_client, db_async, seeded):
    _ = seeded
    headers = await _account_headers(async_client, db_async, "nobody@example.com")
    response = await async_client.delete(ME, headers=headers)
    assert response.status_code == 200, response.text


@pytest.mark.asyncio
async def test_account_app_delete_is_refused_while_employed(
    async_client, db_async, seeded
):
    from src.hr.models import Department, EmploymentRecord, EmploymentStatus

    _ = seeded
    email = "employed@example.com"
    headers = await _account_headers(async_client, db_async, email)
    user = await get_user_by_email(session=db_async, email=email)
    assert user is not None
    if not await db_async.get(Department, "dept_delete_test"):
        db_async.add(
            Department(
                organisation_id="gaa",
                code="dept_delete_test",
                id="dept_delete_test",
                name="Dept Delete Test",
            )
        )
    db_async.add(
        EmploymentRecord(
            organisation_id="gaa",
            user_id=user.id,
            department_id="dept_delete_test",
            employee_number="DELETE-TEST-1",
            position="Officer",
            status=EmploymentStatus.ACTIVE,
        )
    )
    await db_async.commit()

    response = await async_client.delete(ME, headers=headers)
    assert response.status_code == 403, response.text
    assert response.json()["detail"] == (
        "You are still employed. Contact HR before deleting your account."
    )
    assert await get_user_by_email(session=db_async, email=email) is not None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("GET", PREFERENCES, None),
        ("PUT", PREFERENCES, []),
        ("DELETE", ME, None),
    ],
)
async def test_other_app_sessions_are_refused(
    async_client, db_async, seeded, method, path, body
):
    _ = seeded
    secret = await _session(db_async, "bookings", email="booker@example.com")
    headers = await _direct_token(db_async, secret, "bookings")
    kwargs: dict = {"headers": headers}
    if body is not None:
        kwargs["json"] = body
    response = await async_client.request(method, path, **kwargs)
    assert response.status_code == 401, response.text
    assert await get_user_by_email(session=db_async, email="booker@example.com")


@pytest.mark.asyncio
async def test_privileged_account_app_session_needs_mfa_for_preferences(
    async_client, db_async, seeded, monkeypatch
):
    """The privileged-MFA gate applies to the account app's session (#2303)."""
    _ = seeded
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    secret = await _session(db_async, "account", email="chief@example.com")
    user = await get_user_by_email(session=db_async, email="chief@example.com")
    assert user is not None
    user.is_superuser = True
    await db_async.commit()
    headers = await _direct_token(db_async, secret, "account")
    response = await async_client.get(PREFERENCES, headers=headers)
    assert response.status_code == 403, response.text


@pytest.mark.asyncio
async def test_superuser_cannot_delete_own_account_from_the_account_app(
    async_client, db_async, seeded
):
    _ = seeded
    email = "super@example.com"
    secret = await _session(db_async, "account", email=email)
    user = await get_user_by_email(session=db_async, email=email)
    assert user is not None
    user.is_superuser = True
    await db_async.commit()
    headers = await _direct_token(db_async, secret, "account")
    response = await async_client.delete(ME, headers=headers)
    assert response.status_code == 403, response.text
    assert await get_user_by_email(session=db_async, email=email) is not None


async def _age_sessions(db_async, email: str, *, minutes: int, column: str) -> None:
    """Move the person's sessions' original sign-in back by ``minutes``."""
    user = await get_user_by_email(session=db_async, email=email)
    assert user is not None
    values = {column: utc_now() - timedelta(minutes=minutes)}
    if column == "created_at":
        values["signed_in_at"] = None
    await db_async.execute(
        update(LoginSession).where(LoginSession.user_id == user.id).values(**values)
    )
    await db_async.commit()


@pytest.mark.asyncio
@pytest.mark.parametrize("column", ["signed_in_at", "created_at"])
async def test_delete_needs_a_sign_in_from_the_last_ten_minutes(
    async_client, db_async, seeded, column
):
    _ = seeded
    email = f"stale-{column}@example.com"
    headers = await _account_headers(async_client, db_async, email)
    await _age_sessions(db_async, email, minutes=11, column=column)

    response = await async_client.delete(ME, headers=headers)
    assert response.status_code == 403, response.text
    assert response.json()["code"] == RECENT_SIGN_IN_REQUIRED_CODE
    assert "confirm it's you" in response.json()["detail"]
    assert await get_user_by_email(session=db_async, email=email) is not None


@pytest.mark.asyncio
@pytest.mark.usefixtures("deletes_at_once")
async def test_delete_within_ten_minutes_of_sign_in_succeeds(
    async_client, db_async, seeded
):
    _ = seeded
    email = "recent@example.com"
    headers = await _account_headers(async_client, db_async, email)
    await _age_sessions(db_async, email, minutes=9, column="signed_in_at")

    response = await async_client.delete(ME, headers=headers)
    assert response.status_code == 200, response.text
    assert await get_user_by_email(session=db_async, email=email) is None


@pytest.mark.asyncio
async def test_delete_with_a_token_tied_to_no_session_is_refused(
    async_client, db_async, seeded
):
    _ = seeded
    email = "sessionless@example.com"
    await _session(db_async, "auth", email=email)
    user = await get_user_by_email(session=db_async, email=email)
    assert user is not None
    token = create_access_token(str(user.id), expires_delta=timedelta(minutes=5))
    response = await async_client.delete(
        ME, headers={"Authorization": f"Bearer {token}"}
    )
    assert response.status_code == 403, response.text
    assert response.json()["code"] == RECENT_SIGN_IN_REQUIRED_CODE
