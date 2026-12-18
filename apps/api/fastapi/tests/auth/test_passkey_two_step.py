"""A passkey as the two-step of privileged staff (ADR-0082 decision 6, #3095).

Covers the passkey sign-in that reaches a staff route, the second step after a code
sign-in, a recovery code, the cross-host step-up request, the superuser exclusion, the
rule that an emailed code never stands in for a passkey, and what removing a passkey
takes back. Limits use fakeredis; notices are captured at the outbox call."""

import uuid
from datetime import timedelta
from typing import Any

import pytest
from fakeredis import FakeAsyncRedis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import account_notices, sessions, step_up
from src.auth import service as auth_service
from src.auth.account_security import recovery_hash
from src.auth.app_service import _require_app_authenticator
from src.auth.apps import get_app
from src.auth.config import auth_settings
from src.auth.lockout import (
    factor_lockout,
    passkey_fail_account_limit,
    passkey_make_limit,
)
from src.auth.models import Session as LoginSession
from src.auth.models import User
from src.auth.modern_models import AuthChallenge
from src.auth.passkeys import two_step
from src.auth.passkeys.models import PasskeyCredential
from src.auth.privileged_mfa import require_mfa_session
from src.auth.superuser_mfa import SuperuserMfaRequiredError, require_superuser_mfa
from src.exceptions import AppException, AuthorizationError
from src.feature_flags import service as flag_service
from src.feature_flags.models import FeatureFlag
from src.utils.datetime import utc_now
from tests.auth.passkey_authenticator import SoftwareAuthenticator
from tests.auth.test_passkeys import (
    BASE,
    Person,
    add_passkey,
    audit_actions,
    authenticator,
    sign_in,
    sign_in_with,
    staff_person,
    stored,
)
from tests.factories import make_user

pytestmark = pytest.mark.real_step_up

STAFF_ME = "/api/v1/auth/staff/me"
ADMIN_APP = "barrels-admin"


@pytest.fixture(autouse=True)
def notices(monkeypatch: pytest.MonkeyPatch) -> list[account_notices.Change]:
    sent: list[account_notices.Change] = []
    monkeypatch.setattr(
        account_notices, "notify", lambda _s, **fields: sent.append(fields["change"])
    )
    return sent


@pytest.fixture(autouse=True)
def limits(monkeypatch: pytest.MonkeyPatch) -> None:
    for limit in (passkey_fail_account_limit, passkey_make_limit):
        monkeypatch.setattr(limit, "_enabled", False)
    monkeypatch.setattr(
        factor_lockout, "_client", FakeAsyncRedis(decode_responses=True)
    )
    monkeypatch.setattr(factor_lockout, "_enabled", True)
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")


@pytest.fixture(autouse=True)
async def flags_on(db_async: AsyncSession):
    db_async.add(FeatureFlag(key="passkeys", enabled=True, audience={"everyone": True}))
    await db_async.commit()
    flag_service.clear_cache()
    yield
    flag_service.clear_cache()


def bearer(person: Person) -> dict[str, str]:
    return person.headers


async def staff_with_passkey(
    client: Any, db: AsyncSession
) -> tuple[Person, SoftwareAuthenticator]:
    """Staff (not a superuser) with one passkey. Enrolled from a code session, which
    the first passkey of a privileged account needs."""
    person = await staff_person(db, mailbox=True)
    device = authenticator()
    made = await add_passkey(client, person, device)
    assert made.status_code == 201, made.text
    return person, device


async def code_session(db: AsyncSession, user: User) -> Person:
    """A fresh account session opened by an emailed code: no two-step stamp."""
    return await sign_in(db, user, mailbox=True)


async def admin_session(
    db: AsyncSession,
    user: User,
    credential: PasskeyCredential | None = None,
    app_name: str = ADMIN_APP,
) -> Person:
    """A session of a step-up app (barrels-admin unless named) that passed two-step
    by passkey."""
    row, _ = await auth_service.create_session(
        session=db,
        user=user,
        client_type="web",
        app_name=app_name,
        enforce_approval=False,
        mfa_verified_at=utc_now(),
        mfa_method="passkey",
        mfa_credential_id=credential.id if credential else None,
    )
    token, _ = auth_service.issue_access_token_for_user(
        user=user,
        expires_delta=auth_service.get_session_access_token_expires_delta(),
        db_session=row,
    )
    return Person(user, row, token)


async def second_step(
    client: Any, person: Person, device: SoftwareAuthenticator, **kwargs: Any
):
    options = await client.post(f"{BASE}/second-step/options", headers=person.headers)
    assert options.status_code == 200, options.text
    body = options.json()
    return await client.post(
        f"{BASE}/second-step/verify",
        headers=person.headers,
        json={
            "ceremony_token": body["ceremony_token"],
            "credential": device.get(body["options"], **kwargs),
        },
    )


# --- Passkey sign-in on a privileged account --------------------------------------------


async def test_a_passkey_sign_in_reaches_a_staff_route_without_a_code(
    async_client, db_async: AsyncSession
) -> None:
    person, device = await staff_with_passkey(async_client, db_async)
    signed = await sign_in_with(async_client, device)
    assert signed.status_code == 200, signed.text
    headers = {"Authorization": f"Bearer {signed.json()['access_token']}"}
    assert (await async_client.get(STAFF_ME, headers=headers)).status_code == 200
    row = await db_async.get(LoginSession, uuid.UUID(signed.json()["session"]["id"]))
    assert row.mfa_method == "passkey"
    assert row.mfa_credential_id == (await stored(db_async, person.user)).id


async def test_a_passkey_without_user_verification_never_satisfies_two_step(
    async_client, db_async: AsyncSession
) -> None:
    person, device = await staff_with_passkey(async_client, db_async)
    refused = await sign_in_with(async_client, device, verified=False)
    assert refused.status_code == 400
    # Nor does it give the second step to a code session.
    session = await code_session(db_async, person.user)
    answered = await second_step(async_client, session, device, verified=False)
    assert answered.status_code == 400
    await db_async.refresh(session.row)
    assert session.row.mfa_verified_at is None
    assert (
        await async_client.get(STAFF_ME, headers=bearer(session))
    ).status_code == 403


async def test_no_passkey_and_no_authenticator_still_gets_the_enrolment_403(
    async_client, db_async: AsyncSession
) -> None:
    person = await staff_person(db_async, mailbox=True)
    response = await async_client.get(STAFF_ME, headers=bearer(person))
    assert response.status_code == 403
    assert "mfa_enrolment_required" in response.text


async def test_a_registered_passkey_counts_as_enrolled_so_the_enrolment_403_goes(
    async_client, db_async: AsyncSession
) -> None:
    person, _ = await staff_with_passkey(async_client, db_async)
    response = await async_client.get(STAFF_ME, headers=bearer(person))
    # Enrolled but this session has not passed two-step: the other 403.
    assert response.status_code == 403
    assert "mfa_enrolment_required" not in response.text


async def test_an_emailed_code_session_alone_never_reaches_a_staff_route(
    async_client, db_async: AsyncSession
) -> None:
    person, _ = await staff_with_passkey(async_client, db_async)
    session = await code_session(db_async, person.user)
    assert session.row.mfa_verified_at is None
    assert (
        await async_client.get(STAFF_ME, headers=bearer(session))
    ).status_code == 403


# --- The second step after a code sign-in -----------------------------------------------


async def test_a_code_sign_in_plus_a_passkey_second_step_reaches_a_staff_route(
    async_client, db_async: AsyncSession
) -> None:
    person, device = await staff_with_passkey(async_client, db_async)
    session = await code_session(db_async, person.user)
    assert (
        await async_client.get(STAFF_ME, headers=bearer(session))
    ).status_code == 403
    done = await second_step(async_client, session, device)
    assert done.status_code == 200, done.text
    assert done.json()["method"] == "passkey"
    await db_async.refresh(session.row)
    credential = await stored(db_async, person.user)
    assert session.row.mfa_method == "passkey"
    assert session.row.mfa_credential_id == credential.id
    assert (
        await async_client.get(STAFF_ME, headers=bearer(session))
    ).status_code == 200
    assert "passkey_second_step" in await audit_actions(db_async, person.user)


async def test_the_second_step_ceremony_is_bound_to_the_person_and_the_session(
    async_client, db_async: AsyncSession
) -> None:
    person, device = await staff_with_passkey(async_client, db_async)
    other, other_device = await staff_with_passkey(async_client, db_async)
    session = await code_session(db_async, person.user)
    # Another account's passkey never completes it.
    wrong = await second_step(async_client, session, other_device)
    assert wrong.status_code == 400
    # A ceremony started by one session is refused for another session of the person.
    first = await code_session(db_async, person.user)
    second = await code_session(db_async, person.user)
    options = (
        await async_client.post(f"{BASE}/second-step/options", headers=first.headers)
    ).json()
    crossed = await async_client.post(
        f"{BASE}/second-step/verify",
        headers=second.headers,
        json={
            "ceremony_token": options["ceremony_token"],
            "credential": device.get(options["options"]),
        },
    )
    assert crossed.status_code == 400
    await db_async.refresh(second.row)
    assert second.row.mfa_verified_at is None
    # A replay of a spent token is refused too.
    replay = await async_client.post(
        f"{BASE}/second-step/verify",
        headers=first.headers,
        json={
            "ceremony_token": options["ceremony_token"],
            "credential": device.get(options["options"]),
        },
    )
    assert replay.status_code == 400
    _ = other


async def test_wrong_second_step_answers_share_the_authenticator_lockout(
    async_client, db_async: AsyncSession
) -> None:
    person, device = await staff_with_passkey(async_client, db_async)
    session = await code_session(db_async, person.user)
    for _ in range(auth_settings.LOGIN_MAX_FAILED_ATTEMPTS):
        refused = await second_step(async_client, session, device, verified=False)
        assert refused.status_code in (400, 429)
    locked = await async_client.post(
        f"{BASE}/second-step/options", headers=session.headers
    )
    assert locked.status_code == 429
    await db_async.refresh(session.row)
    assert session.row.mfa_verified_at is None


async def test_a_superuser_has_no_passkey_second_step(
    async_client, db_async: AsyncSession
) -> None:
    person = await staff_person(db_async, superuser=True, mailbox=True)
    assert (await add_passkey(async_client, person, authenticator())).status_code == 201
    session = await code_session(db_async, person.user)
    options = await async_client.post(
        f"{BASE}/second-step/options", headers=session.headers
    )
    assert options.status_code == 403
    assert (
        await async_client.get(STAFF_ME, headers=bearer(session))
    ).status_code == 403


async def test_a_person_who_is_not_staff_has_no_passkey_second_step(
    async_client, db_async: AsyncSession
) -> None:
    from tests.auth.test_passkeys import pilot_person

    person = await pilot_person(db_async)
    assert (await add_passkey(async_client, person, authenticator())).status_code == 201
    options = await async_client.post(
        f"{BASE}/second-step/options", headers=person.headers
    )
    assert options.status_code == 403


async def test_a_recovery_code_is_the_second_step_when_the_passkey_is_lost(
    async_client, db_async: AsyncSession
) -> None:
    person, _ = await staff_with_passkey(async_client, db_async)
    await db_async.refresh(person.user)
    assert len(person.user.mfa_recovery_hashes) == 8
    session = await code_session(db_async, person.user)
    wrong = await async_client.post(
        f"{BASE}/second-step/recovery",
        headers=session.headers,
        json={"code": "nope-nope"},
    )
    assert wrong.status_code == 400
    code = "ABCDEF123456ABCDEF123456"
    person.user.mfa_recovery_hashes = [recovery_hash(code)]
    db_async.add(person.user)
    await db_async.commit()
    done = await async_client.post(
        f"{BASE}/second-step/recovery", headers=session.headers, json={"code": code}
    )
    assert done.status_code == 200, done.text
    assert (
        await async_client.get(STAFF_ME, headers=bearer(session))
    ).status_code == 200
    await db_async.refresh(person.user)
    assert person.user.mfa_recovery_hashes == []
    # Single use: a second session cannot reuse it.
    again = await code_session(db_async, person.user)
    reused = await async_client.post(
        f"{BASE}/second-step/recovery", headers=again.headers, json={"code": code}
    )
    assert reused.status_code == 400


async def _recovered_session(
    async_client, db_async: AsyncSession
) -> tuple[Person, Person]:
    """Passkey-only staff whose emailed-code session passed two-step by recovery code."""
    person, _ = await staff_with_passkey(async_client, db_async)
    session = await code_session(db_async, person.user)
    code = "ABCDEF123456ABCDEF123456"
    person.user.mfa_recovery_hashes = [recovery_hash(code)]
    db_async.add(person.user)
    await db_async.commit()
    done = await async_client.post(
        f"{BASE}/second-step/recovery", headers=session.headers, json={"code": code}
    )
    assert done.status_code == 200, done.text
    await db_async.refresh(session.row)
    return person, session


async def test_a_recovery_stamp_survives_rotation_for_passkey_only_staff(
    async_client, db_async: AsyncSession
) -> None:
    person, session = await _recovered_session(async_client, db_async)
    assert person.user.totp_enabled is False
    assert session.row.mfa_method == "recovery_code"
    rotated, _secret = await sessions.rotate_session(
        session=db_async, db_session=session.row, user=person.user
    )
    assert rotated.mfa_verified_at is not None
    assert rotated.mfa_method == "recovery_code"
    token, _ = auth_service.issue_access_token_for_user(
        user=person.user,
        expires_delta=auth_service.get_session_access_token_expires_delta(),
        db_session=rotated,
    )
    got = await async_client.get(STAFF_ME, headers={"Authorization": f"Bearer {token}"})
    assert got.status_code == 200, got.text


async def test_a_recovery_stamp_is_dropped_on_rotation_once_the_passkey_is_gone(
    async_client, db_async: AsyncSession
) -> None:
    person, session = await _recovered_session(async_client, db_async)
    credential = await stored(db_async, person.user)
    credential.disabled_at = utc_now()
    db_async.add(credential)
    await db_async.commit()
    rotated, _secret = await sessions.rotate_session(
        session=db_async, db_session=session.row, user=person.user
    )
    assert rotated.mfa_verified_at is None
    assert rotated.mfa_method is None


# --- Superusers keep the authenticator app --------------------------------------------------


async def test_a_superuser_with_only_a_passkey_is_still_refused(
    async_client, db_async: AsyncSession
) -> None:
    person = await staff_person(db_async, superuser=True, mailbox=True)
    device = authenticator()
    assert (await add_passkey(async_client, person, device)).status_code == 201
    with pytest.raises(SuperuserMfaRequiredError):
        require_superuser_mfa(person.user)
    signed = await sign_in_with(async_client, device)
    assert signed.status_code == 200
    row = await db_async.get(LoginSession, uuid.UUID(signed.json()["session"]["id"]))
    assert row.mfa_verified_at is None
    headers = {"Authorization": f"Bearer {signed.json()['access_token']}"}
    refused = await async_client.get(STAFF_ME, headers=headers)
    assert refused.status_code == 403
    assert "mfa_enrolment_required" in refused.text
    with pytest.raises(AuthorizationError):
        await require_mfa_session(
            db_async, person.user, login_session=row, app_key=None
        )


# --- Step-up across hosts ---------------------------------------------------------------------


async def make_request(
    client: Any, admin: Person, action: str = "change_access"
) -> str:
    response = await client.post(
        f"{BASE}/step-up/requests", headers=admin.headers, json={"action": action}
    )
    assert response.status_code == 201, response.text
    return response.json()["request_id"]


async def approve(
    client: Any,
    auth_site: Person,
    device: SoftwareAuthenticator,
    request_id: str,
    **kwargs: Any,
):
    options = await client.post(
        f"{BASE}/step-up/options",
        headers=auth_site.headers,
        json={"request_id": request_id},
    )
    if options.status_code != 200:
        return options
    body = options.json()
    return await client.post(
        f"{BASE}/step-up/verify",
        headers=auth_site.headers,
        json={
            "request_id": request_id,
            "ceremony_token": body["ceremony_token"],
            "credential": device.get(body["options"], **kwargs),
        },
    )


async def redeem(client: Any, admin: Person, request_id: str):
    return await client.post(
        f"{BASE}/step-up/redeem",
        headers=admin.headers,
        json={"request_id": request_id},
    )


async def stepped_setup(client: Any, db: AsyncSession):
    person, device = await staff_with_passkey(client, db)
    credential = await stored(db, person.user)
    admin = await admin_session(db, person.user, credential)
    auth_site = await sign_in(db, person.user, mailbox=True)
    return person, device, credential, admin, auth_site


async def test_a_passkey_step_up_round_trip_stamps_the_admin_session_once(
    async_client, db_async: AsyncSession
) -> None:
    person, device, credential, admin, auth_site = await stepped_setup(
        async_client, db_async
    )
    request_id = await make_request(async_client, admin)
    described = await async_client.post(
        f"{BASE}/step-up/describe",
        headers=auth_site.headers,
        json={"request_id": request_id},
    )
    assert described.status_code == 200
    assert described.json()["action"] == two_step.STEP_UP_ACTION_TEXT["change_access"]
    assert described.json()["app_label"]
    done = await approve(async_client, auth_site, device, request_id)
    assert done.status_code == 200, done.text
    assert done.json()["return_url"].startswith("http")
    redeemed = await redeem(async_client, admin, request_id)
    assert redeemed.status_code == 200, redeemed.text
    await db_async.refresh(admin.row)
    assert admin.row.step_up_verified_at is not None
    assert admin.row.step_up_credential_id == credential.id
    await step_up.require_step_up(
        db_async, person.user, admin.headers["Authorization"][7:]
    )
    # Redeeming twice fails.
    assert (await redeem(async_client, admin, request_id)).status_code == 400
    actions = await audit_actions(db_async, person.user)
    assert "step_up_requested" in actions
    assert "passkey_step_up" in actions
    assert "step_up" in actions


@pytest.mark.parametrize("app_key", ["hr", "gaa-admin"])
async def test_a_passkey_step_up_works_on_an_hr_or_gms_portal_session(
    async_client, db_async: AsyncSession, app_key: str
) -> None:
    """#4185: the same request, ceremony and redeem stamp the session of that app."""
    person, device = await staff_with_passkey(async_client, db_async)
    credential = await stored(db_async, person.user)
    portal = await admin_session(db_async, person.user, credential, app_name=app_key)
    auth_site = await sign_in(db_async, person.user, mailbox=True)
    request_id = await make_request(async_client, portal, "view_pay")
    described = await async_client.post(
        f"{BASE}/step-up/describe",
        headers=auth_site.headers,
        json={"request_id": request_id},
    )
    assert described.status_code == 200, described.text
    assert described.json()["app_label"] == get_app(app_key).label
    assert described.json()["action"] == two_step.STEP_UP_ACTION_TEXT["view_pay"]
    done = await approve(async_client, auth_site, device, request_id)
    assert done.status_code == 200, done.text
    # The return address is the app the session belongs to, not the admin console.
    assert done.json()["return_url"] == get_app(app_key).url
    redeemed = await redeem(async_client, portal, request_id)
    assert redeemed.status_code == 200, redeemed.text
    await db_async.refresh(portal.row)
    assert portal.row.step_up_verified_at is not None
    assert portal.row.step_up_credential_id == credential.id
    assert (await redeem(async_client, portal, request_id)).status_code == 400


async def test_a_passkey_step_up_is_refused_on_a_session_of_another_app(
    async_client, db_async: AsyncSession
) -> None:
    person, _device = await staff_with_passkey(async_client, db_async)
    credential = await stored(db_async, person.user)
    other = await admin_session(db_async, person.user, credential, app_name="cms")
    refused = await async_client.post(
        f"{BASE}/step-up/requests",
        headers=other.headers,
        json={"action": "view_pay"},
    )
    assert refused.status_code == 403


async def test_an_hr_request_cannot_be_redeemed_by_the_admin_session_of_the_person(
    async_client, db_async: AsyncSession
) -> None:
    person, device = await staff_with_passkey(async_client, db_async)
    credential = await stored(db_async, person.user)
    hr = await admin_session(db_async, person.user, credential, app_name="hr")
    admin = await admin_session(db_async, person.user, credential)
    auth_site = await sign_in(db_async, person.user, mailbox=True)
    request_id = await make_request(async_client, hr, "view_pay")
    assert (
        await approve(async_client, auth_site, device, request_id)
    ).status_code == 200
    assert (await redeem(async_client, admin, request_id)).status_code == 400
    await db_async.refresh(admin.row)
    assert admin.row.step_up_verified_at is None


async def test_a_step_up_request_redeemed_by_another_session_fails_and_is_used_up(
    async_client, db_async: AsyncSession
) -> None:
    person, device, _credential, admin, auth_site = await stepped_setup(
        async_client, db_async
    )
    other_admin = await admin_session(db_async, person.user)
    request_id = await make_request(async_client, admin)
    assert (
        await approve(async_client, auth_site, device, request_id)
    ).status_code == 200
    assert (await redeem(async_client, other_admin, request_id)).status_code == 400
    # Used up: the right session cannot redeem it either.
    assert (await redeem(async_client, admin, request_id)).status_code == 400
    await db_async.refresh(other_admin.row)
    assert other_admin.row.step_up_verified_at is None


async def test_a_step_up_request_after_five_minutes_fails(
    async_client, db_async: AsyncSession
) -> None:
    _person, device, _credential, admin, auth_site = await stepped_setup(
        async_client, db_async
    )
    request_id = await make_request(async_client, admin)
    assert (
        await approve(async_client, auth_site, device, request_id)
    ).status_code == 200
    for row in await db_async.scalars(
        select(AuthChallenge).where(AuthChallenge.purpose == "passkey_step_req")
    ):
        row.expires_at = utc_now() - timedelta(seconds=1)
        db_async.add(row)
    await db_async.commit()
    assert (await redeem(async_client, admin, request_id)).status_code == 400
    await db_async.refresh(admin.row)
    assert admin.row.step_up_verified_at is None


async def test_an_unverified_request_cannot_be_redeemed(
    async_client, db_async: AsyncSession
) -> None:
    _person, _device, _credential, admin, _auth_site = await stepped_setup(
        async_client, db_async
    )
    request_id = await make_request(async_client, admin)
    assert (await redeem(async_client, admin, request_id)).status_code == 400
    await db_async.refresh(admin.row)
    assert admin.row.step_up_verified_at is None


async def test_another_signed_in_account_cannot_complete_someone_elses_request(
    async_client, db_async: AsyncSession
) -> None:
    person, device, _credential, admin, _auth_site = await stepped_setup(
        async_client, db_async
    )
    stranger, stranger_device = await staff_with_passkey(async_client, db_async)
    request_id = await make_request(async_client, admin)
    stranger_site = await sign_in(db_async, stranger.user, mailbox=True)
    # The stranger's own passkey on the stranger's own session: refused, and R is used up.
    refused = await approve(async_client, stranger_site, stranger_device, request_id)
    assert refused.status_code == 400
    auth_site = await sign_in(db_async, person.user, mailbox=True)
    assert (
        await approve(async_client, auth_site, device, request_id)
    ).status_code == 400
    assert (await redeem(async_client, admin, request_id)).status_code == 400


async def test_a_signed_out_browser_cannot_run_the_step_up_ceremony(
    async_client, db_async: AsyncSession
) -> None:
    _person, _device, _credential, admin, _auth_site = await stepped_setup(
        async_client, db_async
    )
    request_id = await make_request(async_client, admin)
    options = await async_client.post(
        f"{BASE}/step-up/options", json={"request_id": request_id}
    )
    assert options.status_code == 401


async def test_the_passkey_of_another_account_does_not_verify_a_request(
    async_client, db_async: AsyncSession
) -> None:
    _person, _device, _credential, admin, auth_site = await stepped_setup(
        async_client, db_async
    )
    _stranger, stranger_device = await staff_with_passkey(async_client, db_async)
    request_id = await make_request(async_client, admin)
    refused = await approve(async_client, auth_site, stranger_device, request_id)
    assert refused.status_code == 400
    assert (await redeem(async_client, admin, request_id)).status_code == 400


async def test_a_step_up_without_user_verification_is_refused_and_uses_the_request_up(
    async_client, db_async: AsyncSession
) -> None:
    _person, device, _credential, admin, auth_site = await stepped_setup(
        async_client, db_async
    )
    request_id = await make_request(async_client, admin)
    refused = await approve(async_client, auth_site, device, request_id, verified=False)
    assert refused.status_code == 400
    assert (
        await approve(async_client, auth_site, device, request_id)
    ).status_code == 400
    assert (await redeem(async_client, admin, request_id)).status_code == 400


async def test_removing_the_passkey_between_verify_and_redeem_blocks_the_stamp(
    async_client, db_async: AsyncSession
) -> None:
    person, device, credential, _admin, auth_site = await stepped_setup(
        async_client, db_async
    )
    # An admin session not itself opened by the passkey, so removal does not end it:
    # the pending request is what stops the stamp.
    admin = await admin_session(db_async, person.user)
    assert (await second_step(async_client, auth_site, device)).status_code == 200
    second_device = authenticator()
    added = await add_passkey(async_client, auth_site, second_device)
    assert added.status_code == 201, added.text
    request_id = await make_request(async_client, admin)
    assert (
        await approve(async_client, auth_site, device, request_id)
    ).status_code == 200
    removed = await async_client.delete(
        f"{BASE}/{credential.id}", headers=auth_site.headers
    )
    assert removed.status_code == 200, removed.text
    assert (await redeem(async_client, admin, request_id)).status_code == 400
    await db_async.refresh(admin.row)
    assert admin.row.step_up_verified_at is None
    assert not (
        await db_async.scalars(
            select(AuthChallenge).where(AuthChallenge.purpose == "passkey_step_req")
        )
    ).all()


async def test_removing_a_passkey_takes_back_the_step_up_it_gave(
    async_client, db_async: AsyncSession
) -> None:
    person, device, credential, admin, auth_site = await stepped_setup(
        async_client, db_async
    )
    assert (await second_step(async_client, auth_site, device)).status_code == 200
    added = await add_passkey(async_client, auth_site, authenticator())
    assert added.status_code == 201, added.text
    request_id = await make_request(async_client, admin)
    assert (
        await approve(async_client, auth_site, device, request_id)
    ).status_code == 200
    assert (await redeem(async_client, admin, request_id)).status_code == 200
    await db_async.refresh(admin.row)
    assert admin.row.step_up_verified_at is not None
    removed = await async_client.delete(
        f"{BASE}/{credential.id}", headers=auth_site.headers
    )
    assert removed.status_code == 200, removed.text
    await db_async.refresh(admin.row)
    assert admin.row.step_up_verified_at is None
    assert admin.row.step_up_credential_id is None
    _ = person


async def test_a_superuser_cannot_ask_for_a_passkey_step_up(
    async_client, db_async: AsyncSession
) -> None:
    person = await staff_person(db_async, superuser=True, mailbox=True)
    assert (await add_passkey(async_client, person, authenticator())).status_code == 201
    row, _ = await auth_service.create_session(
        session=db_async,
        user=person.user,
        client_type="web",
        app_name=ADMIN_APP,
        enforce_approval=False,
        mfa_verified_at=utc_now(),
    )
    token, _ = auth_service.issue_access_token_for_user(
        user=person.user,
        expires_delta=auth_service.get_session_access_token_expires_delta(),
        db_session=row,
    )
    admin = Person(person.user, row, token)
    # (The superuser's session passed with an authenticator stamp for this test.)
    refused = await async_client.post(
        f"{BASE}/step-up/requests",
        headers=admin.headers,
        json={"action": "other_admin"},
    )
    assert refused.status_code in (403, 401)


async def test_a_confirm_stamp_never_stands_in_for_a_passkey_step_up(
    db_async: AsyncSession, async_client
) -> None:
    """An emailed-code or password confirmation stamps ``step_up_verified_at`` but is
    not the passkey proof a passkey-only account needs."""
    person, _device, credential, admin, _auth_site = await stepped_setup(
        async_client, db_async
    )
    token = admin.headers["Authorization"][7:]
    with pytest.raises(step_up.StepUpRequiredError):
        await step_up.require_step_up(db_async, person.user, token)
    # What confirm_identity writes: a fresh stamp and no credential.
    admin.row.step_up_verified_at = utc_now()
    admin.row.step_up_credential_id = None
    db_async.add(admin.row)
    await db_async.commit()
    with pytest.raises(step_up.StepUpRequiredError):
        await step_up.require_step_up(db_async, person.user, token)
    admin.row.step_up_credential_id = credential.id
    db_async.add(admin.row)
    await db_async.commit()
    await step_up.require_step_up(db_async, person.user, token)


# --- Sessions, rotation and the app gates ----------------------------------------------------


async def test_every_stamped_session_records_how_it_passed_two_step(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    stamped, _ = await auth_service.create_session(
        session=db_async, user=user, mfa_verified_at=utc_now()
    )
    # An authenticator-less account's stamp is dropped, so the method goes with it.
    assert stamped.mfa_verified_at is None
    assert stamped.mfa_method is None


async def test_rotation_and_handoff_carry_the_passkey_stamp_and_credential(
    async_client, db_async: AsyncSession
) -> None:
    person, device = await staff_with_passkey(async_client, db_async)
    signed = await sign_in_with(async_client, device)
    source = await db_async.get(LoginSession, uuid.UUID(signed.json()["session"]["id"]))
    credential = await stored(db_async, person.user)
    assert source.sign_in_credential_id == credential.id
    rotated, _secret = await sessions.rotate_session(
        session=db_async, db_session=source, user=person.user
    )
    assert rotated.mfa_method == "passkey"
    assert rotated.mfa_credential_id == credential.id
    assert rotated.sign_in_credential_id == credential.id
    handed, _ = await auth_service.create_session(
        session=db_async,
        user=person.user,
        app_name=ADMIN_APP,
        enforce_approval=False,
        mfa_source_session=rotated,
    )
    assert handed.mfa_verified_at is not None
    assert handed.mfa_method == "passkey"
    assert handed.mfa_credential_id == credential.id
    assert handed.sign_in_credential_id == credential.id


async def test_disabling_the_authenticator_keeps_passkey_stamps_and_recovery_codes(
    async_client, db_async: AsyncSession, monkeypatch
) -> None:
    from cryptography.fernet import Fernet

    from src.auth import totp, totp_enrolment

    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )
    person, device = await staff_with_passkey(async_client, db_async)
    person.user.totp_secret = totp.encrypt_secret("JBSWY3DPEHPK3PXP")
    person.user.totp_enabled = True
    db_async.add(person.user)
    await db_async.commit()
    signed = await sign_in_with(async_client, device)
    passkey_row = await db_async.get(
        LoginSession, uuid.UUID(signed.json()["session"]["id"])
    )
    totp_session, _ = await auth_service.create_session(
        session=db_async, user=person.user, mfa_verified_at=utc_now()
    )
    assert totp_session.mfa_method == "totp"
    await totp_enrolment.disable_totp(session=db_async, user=person.user)
    await db_async.refresh(passkey_row)
    await db_async.refresh(totp_session)
    assert passkey_row.mfa_verified_at is not None
    assert passkey_row.mfa_method == "passkey"
    assert totp_session.mfa_verified_at is None
    await db_async.refresh(person.user)
    assert len(person.user.mfa_recovery_hashes) == 8


async def test_a_passkey_only_console_holder_passes_the_app_gates(
    async_client, db_async: AsyncSession
) -> None:
    app = get_app(ADMIN_APP)
    person, _ = await staff_with_passkey(async_client, db_async)
    assert app.authenticator_required_of(person.user)
    await _require_app_authenticator(db_async, app, person.user)
    # The session is not ended for lacking an authenticator app.
    admin = await admin_session(db_async, person.user)
    assert not await sessions.end_refused_session(
        session=db_async, db_session=admin.row, user=person.user
    )
    # A staff member with no passkey is refused by both.
    bare = await staff_person(db_async, mailbox=True)
    with pytest.raises(AppException):
        await _require_app_authenticator(db_async, app, bare.user)
    bare_admin = await admin_session(db_async, bare.user)
    assert await sessions.end_refused_session(
        session=db_async, db_session=bare_admin.row, user=bare.user
    )


async def test_the_last_passkey_of_passkey_only_staff_stays_until_another_factor_exists(
    async_client, db_async: AsyncSession
) -> None:
    person, device = await staff_with_passkey(async_client, db_async)
    signed = await sign_in_with(async_client, device)
    headers = {"Authorization": f"Bearer {signed.json()['access_token']}"}
    credential = await stored(db_async, person.user)
    refused = await async_client.delete(f"{BASE}/{credential.id}", headers=headers)
    assert refused.status_code == 409
    # With a second passkey the first can go.
    signed_row = await db_async.get(
        LoginSession, uuid.UUID(signed.json()["session"]["id"])
    )
    session = Person(person.user, signed_row, signed.json()["access_token"])
    assert (
        await add_passkey(async_client, session, authenticator())
    ).status_code == 201
    allowed = await async_client.delete(f"{BASE}/{credential.id}", headers=headers)
    assert allowed.status_code == 200, allowed.text


async def test_with_the_flag_off_the_step_up_route_answers_404(
    async_client, db_async: AsyncSession
) -> None:
    person, _device = await staff_with_passkey(async_client, db_async)
    admin = await admin_session(
        db_async, person.user, await stored(db_async, person.user)
    )
    flag = await db_async.scalar(
        select(FeatureFlag).where(FeatureFlag.key == "passkeys")
    )
    flag.enabled = False
    db_async.add(flag)
    await db_async.commit()
    flag_service.clear_cache()
    response = await async_client.post(
        f"{BASE}/step-up/requests",
        headers=admin.headers,
        json={"action": "other_admin"},
    )
    assert response.status_code == 404


# --- Review fixes: no factor from a mailbox alone ------------------------------------------


async def test_a_mailbox_session_cannot_enrol_an_authenticator_beside_a_passkey(
    async_client, db_async: AsyncSession, monkeypatch
) -> None:
    from cryptography.fernet import Fernet

    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )
    setup_path = "/api/v1/auth/users/me/security/2fa/setup"
    activate_path = "/api/v1/auth/users/me/security/2fa/activate"
    person, device = await staff_with_passkey(async_client, db_async)
    session = await code_session(db_async, person.user)
    refused = await async_client.post(setup_path, headers=session.headers)
    assert refused.status_code == 403
    assert refused.json()["code"] == "two_step_session_required"
    refused = await async_client.post(
        activate_path,
        headers=session.headers,
        json={"code": "123456", "email_code": "424242"},
    )
    assert refused.status_code == 403
    await db_async.refresh(person.user)
    assert person.user.totp_enabled is False
    assert len(person.user.mfa_recovery_hashes) == 8
    assert (await second_step(async_client, session, device)).status_code == 200
    allowed = await async_client.post(setup_path, headers=session.headers)
    assert allowed.status_code == 200, allowed.text


@pytest.mark.parametrize("mode", ["enforce", "disabled"])
async def test_a_mailbox_session_never_adds_a_passkey_beside_a_factor(
    async_client, db_async: AsyncSession, monkeypatch, mode: str
) -> None:
    person, device = await staff_with_passkey(async_client, db_async)
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", mode)
    session = await code_session(db_async, person.user)
    refused = await async_client.post(
        f"{BASE}/register/options", headers=session.headers
    )
    assert refused.status_code == 403
    assert refused.json()["code"] == "two_step_session_required"
    assert (await second_step(async_client, session, device)).status_code == 200
    allowed = await async_client.post(
        f"{BASE}/register/options", headers=session.headers
    )
    assert allowed.status_code == 200, allowed.text


async def test_a_step_up_action_is_a_registered_key_with_fixed_wording(
    async_client, db_async: AsyncSession
) -> None:
    _person, _device, _credential, admin, _site = await stepped_setup(
        async_client, db_async
    )
    for bad in ("Approve your payroll", "", None):
        refused = await async_client.post(
            f"{BASE}/step-up/requests", headers=admin.headers, json={"action": bad}
        )
        assert refused.status_code == 422
    missing = await async_client.post(
        f"{BASE}/step-up/requests", headers=admin.headers, json={}
    )
    assert missing.status_code == 422


async def test_a_code_sign_in_to_ticketing_is_sent_to_the_passkey_second_step(
    async_client, db_async: AsyncSession, monkeypatch
) -> None:
    from src.auth import app_service
    from src.auth.models import Role, UserRoleLink
    from src.auth.permissions import seed_permissions_and_roles_async

    monkeypatch.setattr(app_service, "new_code", lambda: "424242")
    person, _device = await staff_with_passkey(async_client, db_async)
    await seed_permissions_and_roles_async(db_async)
    role_id = await db_async.scalar(
        select(Role.id).where(Role.name == "ticketing-member")
    )
    db_async.add(UserRoleLink(user_id=person.user.id, role_id=role_id))
    await db_async.commit()
    base = "/api/v1/auth/apps/ticketing"
    await async_client.post(
        f"{base}/email-code/start", json={"email": person.user.email}
    )
    refused = await async_client.post(
        f"{base}/email-code/verify", json={"email": person.user.email, "code": "424242"}
    )
    assert refused.status_code == 403
    assert refused.json()["code"] == "authenticator_required"
    assert "auth.barrels.gd" in refused.json()["detail"]


# --- Review fixes: one definition of a second factor ----------------------------------------


@pytest.mark.usefixtures("reusable_authenticator_codes")
async def test_disabling_the_authenticator_over_http_keeps_recovery_codes_for_a_passkey(
    async_client, db_async: AsyncSession, monkeypatch
) -> None:
    import pyotp
    from cryptography.fernet import Fernet

    from src.auth import totp

    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )
    person, device = await staff_with_passkey(async_client, db_async)
    secret = pyotp.random_base32()
    person.user.totp_secret = totp.encrypt_secret(secret)
    person.user.totp_enabled = True
    db_async.add(person.user)
    await db_async.commit()
    session = await code_session(db_async, person.user)
    assert (await second_step(async_client, session, device)).status_code == 200
    # Turning two-step off needs the explicit "Confirm it's you" (#3083).
    confirmed = await async_client.post(
        "/api/v1/auth/users/me/confirm",
        headers=session.headers,
        json={"password": "password123", "code": pyotp.TOTP(secret).now()},
    )
    assert confirmed.status_code == 200, confirmed.text
    disabled = await async_client.post(
        "/api/v1/auth/users/me/security/2fa/disable",
        headers=session.headers,
        json={},
    )
    assert disabled.status_code == 200, disabled.text
    await db_async.refresh(person.user)
    assert person.user.totp_enabled is False
    assert len(person.user.mfa_recovery_hashes) == 8


async def test_a_second_passkey_for_someone_whose_passkey_is_only_a_first_factor_follows_the_first_factor_rules(
    async_client, db_async: AsyncSession
) -> None:
    """A holder of an app with ``privileged_members`` is privileged for enrolment only.
    A passkey is not their second factor, so each passkey follows the first-factor
    rules: an emailed-code session."""
    from src.auth.models import Role, UserRoleLink
    from src.auth.permissions import seed_permissions_and_roles_async
    from tests.auth.test_passkeys import pilot_person

    await seed_permissions_and_roles_async(db_async)
    person = await pilot_person(db_async, mailbox=True)
    role_id = await db_async.scalar(
        select(Role.id).where(Role.name == "ticketing-member")
    )
    db_async.add(UserRoleLink(user_id=person.user.id, role_id=role_id))
    await db_async.commit()
    first = await add_passkey(async_client, person, authenticator())
    assert first.status_code == 201, first.text
    assert first.json()["recovery_codes"] is not None
    plain = await sign_in(db_async, person.user)
    refused = await async_client.post(f"{BASE}/register/options", headers=plain.headers)
    assert refused.status_code == 403
    assert refused.json()["code"] == "mailbox_proof_required"
    mailbox = await sign_in(db_async, person.user, mailbox=True)
    allowed = await async_client.post(
        f"{BASE}/register/options", headers=mailbox.headers
    )
    assert allowed.status_code == 200, allowed.text


# --- An absent user handle (WebAuthn: allowCredentials names the account) -----------------


def without_handle(credential: dict[str, Any]) -> dict[str, Any]:
    credential["response"].pop("userHandle", None)
    return credential


async def test_a_second_step_assertion_without_a_user_handle_is_accepted(
    async_client, db_async: AsyncSession
) -> None:
    person, device = await staff_with_passkey(async_client, db_async)
    session = await code_session(db_async, person.user)
    options = (
        await async_client.post(f"{BASE}/second-step/options", headers=session.headers)
    ).json()
    done = await async_client.post(
        f"{BASE}/second-step/verify",
        headers=session.headers,
        json={
            "ceremony_token": options["ceremony_token"],
            "credential": without_handle(device.get(options["options"])),
        },
    )
    assert done.status_code == 200, done.text
    await db_async.refresh(session.row)
    assert session.row.mfa_verified_at is not None


async def test_a_second_step_assertion_with_the_wrong_user_handle_is_refused(
    async_client, db_async: AsyncSession
) -> None:
    person, device = await staff_with_passkey(async_client, db_async)
    session = await code_session(db_async, person.user)
    refused = await second_step(
        async_client, session, device, user_handle=b"someone-elses-handle-01"
    )
    assert refused.status_code == 400
    await db_async.refresh(session.row)
    assert session.row.mfa_verified_at is None


async def test_a_step_up_assertion_without_a_user_handle_is_accepted(
    async_client, db_async: AsyncSession
) -> None:
    _, device, _, admin, auth_site = await stepped_setup(async_client, db_async)
    request_id = await make_request(async_client, admin)
    options = (
        await async_client.post(
            f"{BASE}/step-up/options",
            headers=auth_site.headers,
            json={"request_id": request_id},
        )
    ).json()
    done = await async_client.post(
        f"{BASE}/step-up/verify",
        headers=auth_site.headers,
        json={
            "request_id": request_id,
            "ceremony_token": options["ceremony_token"],
            "credential": without_handle(device.get(options["options"])),
        },
    )
    assert done.status_code == 200, done.text
    assert (await redeem(async_client, admin, request_id)).status_code == 200


async def test_a_step_up_assertion_with_the_wrong_user_handle_uses_the_request_up(
    async_client, db_async: AsyncSession
) -> None:
    _, device, _, admin, auth_site = await stepped_setup(async_client, db_async)
    request_id = await make_request(async_client, admin)
    refused = await approve(
        async_client, auth_site, device, request_id, user_handle=b"someone-elses-hd-01"
    )
    assert refused.status_code == 400
    assert (await redeem(async_client, admin, request_id)).status_code == 400


async def test_discoverable_sign_in_still_needs_the_user_handle(
    async_client, db_async: AsyncSession
) -> None:
    person, device = await staff_with_passkey(async_client, db_async)
    options = (await async_client.post(f"{BASE}/sign-in/options")).json()
    refused = await async_client.post(
        f"{BASE}/sign-in/verify",
        json={
            "ceremony_token": options["ceremony_token"],
            "credential": without_handle(device.get(options["options"])),
        },
    )
    assert refused.status_code == 400
    _ = person


async def test_second_step_options_are_refused_when_no_passkey_is_active(
    async_client, db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    person, _ = await staff_with_passkey(async_client, db_async)
    session = await code_session(db_async, person.user)

    async def none_left(*_a: Any, **_k: Any) -> list[PasskeyCredential]:
        return []

    monkeypatch.setattr(two_step.service, "_credentials", none_left)
    refused = await async_client.post(
        f"{BASE}/second-step/options", headers=session.headers
    )
    assert refused.status_code == 403
    issued = await db_async.scalars(
        select(AuthChallenge).where(
            AuthChallenge.purpose == two_step.SECOND_STEP_PURPOSE
        )
    )
    assert issued.first() is None


async def test_step_up_options_lock_the_account_before_the_request(
    async_client, db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The lock order of verification: account row, then request R (so options and
    verify cannot wait on each other in a cycle)."""
    _, device, _, admin, auth_site = await stepped_setup(async_client, db_async)
    request_id = await make_request(async_client, admin)
    order: list[str] = []
    real_refresh = AsyncSession.refresh
    real_load = two_step._load_request

    async def refresh(self: AsyncSession, instance: Any, *a: Any, **k: Any) -> None:
        if isinstance(instance, User) and k.get("with_for_update"):
            order.append("account")
        await real_refresh(self, instance, *a, **k)

    async def load(*a: Any, **k: Any) -> Any:
        order.append("request")
        return await real_load(*a, **k)

    monkeypatch.setattr(AsyncSession, "refresh", refresh)
    monkeypatch.setattr(two_step, "_load_request", load)
    done = await approve(async_client, auth_site, device, request_id)
    assert done.status_code == 200, done.text
    assert order[:2] == ["account", "request"]


async def _redeemed_session(
    client: Any, db: AsyncSession, action: str, app_key: str = ADMIN_APP
) -> tuple[Person, Person, Any]:
    person, device = await staff_with_passkey(client, db)
    credential = await stored(db, person.user)
    admin = await admin_session(db, person.user, credential, app_name=app_key)
    auth_site = await sign_in(db, person.user, mailbox=True)
    request_id = await make_request(client, admin, action)
    done = await approve(client, auth_site, device, request_id)
    assert done.status_code == 200, done.text
    assert (await redeem(client, admin, request_id)).status_code == 200
    await db.refresh(admin.row)
    return person, admin, credential


async def test_a_view_pay_passkey_stamp_does_not_open_other_admin_actions(
    async_client, db_async: AsyncSession
) -> None:
    """#4247: approving the pay read stamps the action, so access and user writes
    still ask again."""
    person, admin, _ = await _redeemed_session(
        async_client, db_async, "view_pay", app_key="hr"
    )
    token = admin.headers["Authorization"][7:]
    assert admin.row.step_up_action == "view_pay"
    await step_up.require_step_up(
        db_async, person.user, token, app_key="hr", action="view_pay"
    )
    with pytest.raises(step_up.StepUpRequiredError):
        await step_up.require_step_up(
            db_async, person.user, token, app_key="hr", action="other_admin"
        )
    with pytest.raises(step_up.StepUpRequiredError):
        await step_up.require_step_up(db_async, person.user, token, app_key="hr")


@pytest.mark.parametrize(
    "action", ["change_access", "change_users", "change_secrets", "move_money"]
)
async def test_an_admin_action_passkey_stamp_does_not_open_pay_reads(
    async_client, db_async: AsyncSession, action: str
) -> None:
    person, admin, _ = await _redeemed_session(async_client, db_async, action)
    token = admin.headers["Authorization"][7:]
    assert admin.row.step_up_action == "other_admin"
    await step_up.require_step_up(db_async, person.user, token)
    with pytest.raises(step_up.StepUpRequiredError):
        await step_up.require_step_up(db_async, person.user, token, action="view_pay")
