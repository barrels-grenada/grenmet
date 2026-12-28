"""The account app's own session (ADR-0057) on the account page's calls.

account.barrels.gd may list, join and leave apps and read its own account,
access and rewards. Every other app's session stays refused, and an inactive
person gets 401 everywhere. A handoff never accepts the account app's session.
"""

from datetime import timedelta

import pyotp
import pytest
from cryptography.fernet import Fernet
from pydantic import SecretStr

from src.auth import service, totp
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.user_queries import get_user_by_email
from src.auth.utils import create_access_token, get_password_hash
from src.organisations.config import organisations_settings
from src.utils.datetime import utc_now
from tests.email_change_proof import code_for

BASE = "/api/v1/auth/account/apps"
ME = "/api/v1/auth/users/me"
ACCESS = "/api/v1/auth/access/me"
TICKETS = "/api/v1/rewards/me/tickets"
HANDOFF = "/api/v1/auth/apps/events/handoff"


async def _session(db_async, app_name, *, email="resident@example.com", active=True):
    user = User(
        email=email,
        username=email.split("@", 1)[0],
        first_name="Resident",
        last_name="Person",
        hashed_password=get_password_hash("Resident-password-123!"),
        email_verified_at=utc_now(),
        is_active=active,
    )
    db_async.add(user)
    await db_async.commit()
    _, secret = await service.create_session(
        session=db_async, user=user, app_name=app_name
    )
    return secret


async def _direct_token(db_async, secret, app: str) -> dict[str, str]:
    """A token for this session with the given app claim, without the exchange.

    The exchange refuses a session the person is not eligible for; the refusal
    under test is the account routes', so the token is minted directly."""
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


async def _bearer(async_client, secret) -> dict[str, str]:
    exchanged = await async_client.post(
        "/api/v1/auth/sessions/access-token", json={"session_token": secret}
    )
    assert exchanged.status_code == 200, exchanged.text
    return {"Authorization": f"Bearer {exchanged.json()['access_token']}"}


@pytest.fixture
async def seeded(monkeypatch, db_async):
    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db_async)
    # Events accepts single sign-on only when its secret is set.
    monkeypatch.setattr(auth_settings, "EVENTS_SSO_CLIENT_SECRET", SecretStr("s" * 40))


@pytest.mark.asyncio
async def test_account_session_lists_joins_and_leaves_apps(
    async_client, db_async, seeded
):
    _ = seeded
    secret = await _session(db_async, "auth", email="first@example.com")
    listed = await async_client.post(BASE, json={"session_token": secret})
    assert listed.status_code == 200, listed.text

    account_secret = await _session(db_async, "account", email="second@example.com")
    listed = await async_client.post(BASE, json={"session_token": account_secret})
    assert listed.status_code == 200, listed.text
    keys = {app["key"]: app for app in listed.json()}
    # The account app is not listed to itself; it is never left from here.
    assert "account" not in keys
    assert "events" in keys

    joined = await async_client.post(
        f"{BASE}/events/join", json={"session_token": account_secret}
    )
    assert joined.status_code == 200, joined.text
    assert joined.json() == {"joined": True, "pending": False}

    left = await async_client.post(
        f"{BASE}/events/leave", json={"session_token": account_secret}
    )
    assert left.status_code == 200, left.text
    assert left.json()["left"] is True


@pytest.mark.asyncio
async def test_other_app_sessions_stay_refused(async_client, db_async, seeded):
    _ = seeded
    bookings = await _session(db_async, "bookings")
    for path in ("", "/events/join", "/events/leave"):
        method = async_client.post
        response = await method(f"{BASE}{path}", json={"session_token": bookings})
        assert response.status_code == 401, path


@pytest.mark.asyncio
async def test_inactive_account_session_is_refused(async_client, db_async, seeded):
    _ = seeded
    secret = await _session(db_async, "auth", email="gone@example.com", active=False)
    response = await async_client.post(BASE, json={"session_token": secret})
    assert response.status_code == 401
    account_secret = await _session(
        db_async, "account", email="gone-too@example.com", active=False
    )
    response = await async_client.post(BASE, json={"session_token": account_secret})
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_account_session_cannot_leave_the_account(async_client, db_async, seeded):
    _ = seeded
    secret = await _session(db_async, "account", email="keeper@example.com")
    response = await async_client.post(
        f"{BASE}/account/leave", json={"session_token": secret}
    )
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_account_session_cannot_start_a_handoff(async_client, db_async, seeded):
    _ = seeded
    secret = await _session(db_async, "account", email="hand@example.com")
    response = await async_client.post(
        HANDOFF,
        json={"session_token": secret, "state": "x" * 24, "join": True},
    )
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_account_app_token_reads_its_own_account_and_access(
    async_client, db_async, seeded
):
    _ = seeded
    secret = await _session(db_async, "account", email="reader@example.com")
    await async_client.post(f"{BASE}/account/join", json={"session_token": secret})
    headers = await _bearer(async_client, secret)
    assert (await async_client.get(ME, headers=headers)).status_code == 200
    assert (await async_client.get(ACCESS, headers=headers)).status_code == 200
    work = await async_client.get(WORK, headers=headers)
    assert (work.status_code, work.json()) == (200, [])
    # Leave and dates stay with the HR app.
    leave = await async_client.get(
        "/api/v1/hr/me/employment",
        params={"organisation_id": "gaa"},
        headers=headers,
    )
    assert leave.status_code == 401
    tickets = await async_client.get(TICKETS, headers=headers)
    assert tickets.status_code == 200, tickets.text


@pytest.mark.asyncio
async def test_other_app_token_is_still_refused_on_the_account_reads(
    async_client, db_async, seeded
):
    _ = seeded
    secret = await _session(db_async, "bookings", email="other@example.com")
    headers = await _direct_token(db_async, secret, "bookings")
    for path in (ME, ACCESS, TICKETS, WORK):
        assert (await async_client.get(path, headers=headers)).status_code == 401, path


WORK = "/api/v1/hr/me/work"
PROFILE = "/api/v1/auth/users/me/profile"
PHOTO = "/api/v1/profile-images/me"
PASSWORD = "Resident-password-123!"
SOME_ID = "00000000-0000-4000-8000-000000000001"


def venue_code_path(venue_id: str) -> str:
    """The venue's rotating check-in code route."""
    return "/".join(("/api/v1/rewards/org/venues", venue_id, "qr-token"))


PROGRAM_ID = "00000000-0000-4000-8000-000000000002"


@pytest.mark.asyncio
async def test_account_app_token_changes_its_own_email(async_client, db_async, seeded):
    _ = seeded
    secret = await _session(db_async, "account", email="mover@example.com")
    joined = await async_client.post(
        f"{BASE}/account/join", json={"session_token": secret}
    )
    assert joined.status_code == 200, joined.text
    headers = await _bearer(async_client, secret)
    mover = await get_user_by_email(session=db_async, email="mover@example.com")
    assert mover is not None
    code = await code_for(db_async, mover.id, "moved@example.com")
    changed = await async_client.patch(
        ME,
        headers=headers,
        json={"email": "moved@example.com", "email_code": code},
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["email"] == "moved@example.com"


@pytest.mark.asyncio
async def test_bookings_token_cannot_change_an_email(async_client, db_async, seeded):
    _ = seeded
    secret = await _session(db_async, "bookings", email="booker2@example.com")
    headers = await _direct_token(db_async, secret, "bookings")
    response = await async_client.patch(
        ME,
        headers=headers,
        json={"email": "nope@example.com", "email_code": "123456"},
    )
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_privileged_account_app_token_needs_mfa_for_profile_writes(
    async_client, db_async, seeded, monkeypatch
):
    """#2303: a superuser's account-app session without MFA cannot edit the profile."""
    _ = seeded
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    secret = await _session(db_async, "account", email="boss@example.com")
    user = await get_user_by_email(session=db_async, email="boss@example.com")
    assert user is not None
    user.is_superuser = True
    await db_async.commit()
    headers = await _direct_token(db_async, secret, "account")
    response = await async_client.patch(
        ME, headers=headers, json={"first_name": "Changed"}
    )
    assert response.status_code == 403, response.text


@pytest.mark.asyncio
async def test_privileged_account_app_token_with_mfa_edits_the_profile(
    async_client, db_async, seeded, monkeypatch
):
    _ = seeded
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )
    secret = await _session(db_async, "account", email="boss2@example.com")
    user = await get_user_by_email(session=db_async, email="boss2@example.com")
    assert user is not None
    user.is_superuser = True
    user.totp_secret = totp.encrypt_secret(pyotp.random_base32())
    user.totp_enabled = True
    row = await service.get_active_session_by_secret(
        session=db_async, session_secret=secret
    )
    assert row is not None
    row.mfa_verified_at = utc_now()
    await db_async.commit()
    headers = await _direct_token(db_async, secret, "account")
    response = await async_client.patch(
        ME, headers=headers, json={"first_name": "Changed"}
    )
    assert response.status_code == 200, response.text


# Every route the account page calls that now admits the account app's token.
# A bookings-app token must be refused on each of them, before any body check.
ACCOUNT_APP_ROUTES = [
    ("GET", ME, None),
    ("PATCH", ME, {}),
    ("POST", "/api/v1/auth/users/me/staff-access-request", None),
    ("GET", PROFILE, None),
    ("PATCH", PROFILE, {}),
    ("GET", PHOTO, None),
    ("PATCH", "/api/v1/auth/users/me/password", {}),
    ("GET", "/api/v1/auth/users/me/terms", None),
    ("GET", "/api/v1/auth/users/me/username", None),
    ("POST", "/api/v1/auth/users/me/password/code", None),
    ("POST", "/api/v1/auth/passkeys/register/options", {}),
    ("POST", "/api/v1/auth/users/me/security/recovery-codes", {}),
    ("DELETE", f"/api/v1/auth/users/me/security/sessions/{SOME_ID}", None),
    ("POST", "/api/v1/auth/users/me/security/2fa/setup", {}),
    ("POST", "/api/v1/auth/users/me/security/2fa/activate", {}),
    ("POST", "/api/v1/auth/users/me/security/2fa/disable", {}),
    ("POST", "/api/v1/auth/users/me/email-change/code", None),
    ("GET", ACCESS, None),
    ("GET", "/api/v1/rewards/me", None),
    ("GET", "/api/v1/rewards/me/badges", None),
    ("GET", TICKETS, None),
    ("GET", "/api/v1/rewards/me/passport", None),
    ("GET", "/api/v1/rewards/me/achievements", None),
    ("GET", "/api/v1/rewards/me/streak", None),
    ("POST", "/api/v1/rewards/me/check-ins", {"token": "x" * 12}),
    ("POST", "/api/v1/rewards/me/redemptions", {"program_id": PROGRAM_ID}),
    ("GET", "/api/v1/bookings/me/bookings", None),
    ("POST", BASE, None),
    ("POST", f"{BASE}/events/join", None),
    ("POST", f"{BASE}/events/leave", None),
    # The organisation screens (#2272 slice 3): memberships, invitations and the
    # organisation rewards admin. Each one is called by an account page.
    ("GET", "/api/v1/organisations/mine", None),
    ("POST", "/api/v1/organisations/invitations/accept", {"token": "x" * 20}),
    ("GET", "/api/v1/rewards/programs", None),
    ("POST", "/api/v1/rewards/programs", {}),
    ("PATCH", f"/api/v1/rewards/programs/{PROGRAM_ID}", {}),
    ("GET", "/api/v1/rewards/org/leaderboard", None),
    ("POST", f"/api/v1/rewards/org/programs/{PROGRAM_ID}/pause", None),
    ("POST", f"/api/v1/rewards/org/programs/{PROGRAM_ID}/resume", None),
    ("GET", "/api/v1/rewards/org/entries", None),
    ("GET", "/api/v1/rewards/org/redemptions", None),
    ("POST", "/api/v1/rewards/redemptions/confirm", {"code": "ABCD2345"}),
    ("GET", "/api/v1/rewards/org/venues", None),
    ("POST", "/api/v1/rewards/org/venues", {"name": "Door"}),
    ("GET", venue_code_path(SOME_ID), None),
    ("GET", "/api/v1/rewards/org/trails", None),
    ("POST", "/api/v1/rewards/org/trails", {}),
    ("PATCH", f"/api/v1/rewards/org/trails/{SOME_ID}", {}),
    ("POST", f"/api/v1/rewards/org/trails/{SOME_ID}/stops", {}),
    ("GET", "/api/v1/rewards/org/achievements", None),
    ("POST", "/api/v1/rewards/org/achievements", {}),
    ("GET", "/api/v1/rewards/org/challenges", None),
    ("POST", "/api/v1/rewards/org/challenges", {}),
    ("POST", f"/api/v1/rewards/org/challenges/{SOME_ID}/pause", None),
    ("POST", f"/api/v1/rewards/org/challenges/{SOME_ID}/resume", None),
]


@pytest.mark.asyncio
@pytest.mark.parametrize(("method", "path", "body"), ACCOUNT_APP_ROUTES)
async def test_bookings_session_is_refused_on_every_account_route(
    async_client, db_async, seeded, method, path, body
):
    _ = seeded
    secret = await _session(db_async, "bookings", email="refused@example.com")
    headers = await _direct_token(db_async, secret, "bookings")
    kwargs: dict = {"headers": headers}
    if body is not None:
        kwargs["json"] = body
    if path == BASE:
        kwargs["json"] = {"session_token": secret}
    elif path.startswith(BASE):
        kwargs.setdefault("json", {"session_token": secret})
    response = await async_client.request(method, path, **kwargs)
    assert response.status_code == 401, (method, path, response.text)


# The only own-account routes the Bookings Studio may call (owner decision,
# 11 Dec 2026, #3618): "Confirm it's you" and the read that tells the dialog which
# proof to ask for. ``CONFIRM_IDENTITY_APPS`` is separate from ``OWN_ACCOUNT_APPS``.
CONFIRM_ROUTES = [
    ("GET", "/api/v1/auth/users/me/security", None),
    ("POST", "/api/v1/auth/users/me/confirm/code", None),
    ("POST", "/api/v1/auth/users/me/confirm", {}),
]


@pytest.mark.asyncio
@pytest.mark.parametrize(("method", "path", "body"), CONFIRM_ROUTES)
async def test_account_session_reaches_the_confirm_routes(
    async_client, db_async, seeded, method, path, body
):
    # The Bookings Studio's own session is proved end to end, with a real
    # organisation, in tests/bookings/test_profile_payment_confirmation.py.
    _ = seeded
    secret = await _session(db_async, "account", email="confirm-account@example.com")
    joined = await async_client.post(
        f"{BASE}/account/join", json={"session_token": secret}
    )
    assert joined.status_code == 200, joined.text
    headers = await _bearer(async_client, secret)
    kwargs: dict = {"headers": headers}
    if body is not None:
        kwargs["json"] = body
    response = await async_client.request(method, path, **kwargs)
    assert response.status_code not in (401, 403), (path, response.text)


@pytest.mark.asyncio
@pytest.mark.parametrize(("method", "path", "body"), CONFIRM_ROUTES)
async def test_other_apps_are_refused_on_the_confirm_routes(
    async_client, db_async, seeded, method, path, body
):
    _ = seeded
    secret = await _session(db_async, "events", email="confirm-events@example.com")
    headers = await _direct_token(db_async, secret, "events")
    kwargs: dict = {"headers": headers}
    if body is not None:
        kwargs["json"] = body
    response = await async_client.request(method, path, **kwargs)
    assert response.status_code == 401, (path, response.text)


@pytest.mark.asyncio
async def test_account_app_is_not_listed_to_itself(
    async_client, db_async, seeded, monkeypatch
):
    _ = seeded
    # With its single sign-on secret set, the account app is a registered app.
    monkeypatch.setattr(auth_settings, "ACCOUNT_SSO_CLIENT_SECRET", SecretStr("a" * 40))
    secret = await _session(db_async, "account", email="listed@example.com")
    listed = await async_client.post(BASE, json={"session_token": secret})
    assert listed.status_code == 200, listed.text
    assert "account" not in {app["key"] for app in listed.json()}


# The security area's routes (dev #2281 and this PR) admit the account app's
# own token. Each one must answer, not 401; the body may then be refused on its
# own checks (a wrong password, a missing code), which is fine.
@pytest.mark.asyncio
@pytest.mark.parametrize(("method", "path", "body"), ACCOUNT_APP_ROUTES)
async def test_account_app_token_is_admitted_on_every_account_route(
    async_client, db_async, seeded, method, path, body
):
    _ = seeded
    secret = await _session(db_async, "account", email="admitted@example.com")
    joined = await async_client.post(
        f"{BASE}/account/join", json={"session_token": secret}
    )
    assert joined.status_code == 200, joined.text
    headers = await _bearer(async_client, secret)
    kwargs: dict = {"headers": headers}
    if body is not None:
        kwargs["json"] = body
    response = await async_client.request(method, path, **kwargs)
    assert response.status_code != 401, (method, path, response.text)


async def _owner_org(db_async, email):
    """The person behind ``email`` as the owner of a rewards-entitled organisation."""
    from src.organisations.models import MembershipRole
    from tests.organisations.support import make_org

    user = await get_user_by_email(session=db_async, email=email)
    assert user is not None
    return await make_org(
        db_async,
        "Account Cafe",
        members=((user, MembershipRole.OWNER),),
        apps=("rewards",),
    )


@pytest.mark.asyncio
async def test_account_app_token_runs_an_organisation_through_the_account_page_calls(
    async_client, db_async, seeded, monkeypatch
):
    """Memberships, the rewards admin reads and writes, and the venue code, as the
    account app calls them: its own token plus the organisation header."""
    _ = seeded
    # A venue's code is signed with an organisation secret.
    monkeypatch.setattr(
        organisations_settings,
        "ORG_SECRET_ENCRYPTION_KEYS",
        [Fernet.generate_key().decode()],
    )
    email = "owner@example.com"
    secret = await _session(db_async, "account", email=email)
    joined = await async_client.post(
        f"{BASE}/account/join", json={"session_token": secret}
    )
    assert joined.status_code == 200, joined.text
    organisation = await _owner_org(db_async, email)
    headers = await _bearer(async_client, secret)
    acting = {**headers, "X-Barrels-Organisation": organisation.id}

    mine = await async_client.get("/api/v1/organisations/mine", headers=headers)
    assert mine.status_code == 200, mine.text
    assert [row["organisation"]["id"] for row in mine.json()] == [organisation.id]

    programmes = await async_client.get("/api/v1/rewards/programs", headers=acting)
    assert programmes.status_code == 200, programmes.text
    created = await async_client.post(
        "/api/v1/rewards/org/venues", headers=acting, json={"name": "Front door"}
    )
    assert created.status_code in (200, 201), created.text
    venues = await async_client.get("/api/v1/rewards/org/venues", headers=acting)
    assert venues.status_code == 200, venues.text
    venue_id = created.json()["id"]
    code = await async_client.get(venue_code_path(venue_id), headers=acting)
    assert code.status_code == 200, code.text

    # Membership is still proven: another organisation's id is a 404.
    stranger = await async_client.get(
        "/api/v1/rewards/org/venues",
        headers={**headers, "X-Barrels-Organisation": "org_not_mine"},
    )
    assert stranger.status_code == 404, stranger.text


@pytest.mark.asyncio
async def test_bookings_token_is_refused_on_an_organisation_it_belongs_to(
    async_client, db_async, seeded
):
    _ = seeded
    email = "bookings-owner@example.com"
    secret = await _session(db_async, "bookings", email=email)
    organisation = await _owner_org(db_async, email)
    headers = await _direct_token(db_async, secret, "bookings")
    for path in ("/api/v1/rewards/org/venues", "/api/v1/rewards/programs"):
        response = await async_client.get(
            path, headers={**headers, "X-Barrels-Organisation": organisation.id}
        )
        assert response.status_code == 401, (path, response.text)
    mine = await async_client.get("/api/v1/organisations/mine", headers=headers)
    assert mine.status_code == 401, mine.text
