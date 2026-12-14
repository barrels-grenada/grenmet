"""Passkeys API (ADR-0082, #3092): make, sign in, list, rename, remove.

A software authenticator (``passkey_authenticator``) signs real challenges, so
py_webauthn checks real signatures, origins and flags. Notices are captured at the
outbox call; limits use fakeredis."""

import json
import uuid
from datetime import timedelta
from typing import Any

import pytest
from fakeredis import FakeAsyncRedis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import account_notices, service
from src.auth.app_service import revoke_access_material
from src.auth.config import auth_settings
from src.auth.lockout import (
    passkey_fail_account_limit,
    passkey_make_limit,
)
from src.auth.models import Session as LoginSession
from src.auth.models import User
from src.auth.modern_models import AuthChallenge
from src.auth.passkeys.models import PasskeyCredential
from src.feature_flags import service as flag_service
from src.feature_flags.models import FeatureFlag
from src.utils.datetime import utc_now
from tests.auth.passkey_authenticator import SoftwareAuthenticator
from tests.factories import assign_role, make_role_with_permission, make_user

BASE = "/api/v1/auth/passkeys"
GENERIC = "That passkey could not be used. Try another way to sign in."


@pytest.fixture(autouse=True)
def notices(monkeypatch: pytest.MonkeyPatch) -> list[account_notices.Change]:
    sent: list[account_notices.Change] = []
    monkeypatch.setattr(
        account_notices,
        "notify",
        lambda _session, **fields: sent.append(fields["change"]),
    )
    return sent


@pytest.fixture(autouse=True)
def no_shared_limits(monkeypatch: pytest.MonkeyPatch) -> None:
    """The live Redis is shared; tests that exercise a limit patch their own."""
    for limit in (
        passkey_fail_account_limit,
        passkey_make_limit,
    ):
        monkeypatch.setattr(limit, "_enabled", False)


@pytest.fixture(autouse=True)
async def flags_on(db_async: AsyncSession):
    db_async.add(FeatureFlag(key="passkeys", enabled=True, audience={"everyone": True}))
    await db_async.commit()
    flag_service.clear_cache()
    yield
    flag_service.clear_cache()


def authenticator(**kwargs: Any) -> SoftwareAuthenticator:
    return SoftwareAuthenticator(
        origin=auth_settings.PASSKEY_ORIGIN, rp_id=auth_settings.PASSKEY_RP_ID, **kwargs
    )


class Person:
    def __init__(self, user: User, row: LoginSession, token: str) -> None:
        self.user = user
        self.row = row
        self.headers = {"Authorization": f"Bearer {token}"}


async def sign_in(
    db: AsyncSession, user: User, *, minutes_ago: int = 0, mailbox: bool = False
) -> Person:
    now = utc_now() - timedelta(minutes=minutes_ago)
    row, _ = await service.create_session(
        session=db,
        user=user,
        client_type="web",
        app_name="auth",
        enforce_approval=False,
        signed_in_at=now,
        email_code_verified_at=now if mailbox else None,
    )
    token, _ = service.issue_access_token_for_user(
        user=user,
        expires_delta=service.get_session_access_token_expires_delta(),
        db_session=row,
    )
    return Person(user, row, token)


async def pilot_person(db: AsyncSession, **kwargs: Any) -> Person:
    """An ordinary account named on the pilot flag."""
    user = await make_user(db)
    flag = await db.scalar(
        select(FeatureFlag).where(FeatureFlag.key == "passkeys-pilot")
    )
    if flag is None:
        db.add(
            FeatureFlag(
                key="passkeys-pilot",
                enabled=True,
                audience={"user_ids": [str(user.id)]},
            )
        )
    else:
        flag.audience = {"user_ids": [*flag.audience["user_ids"], str(user.id)]}
    await db.commit()
    flag_service.clear_cache()
    return await sign_in(db, user, **kwargs)


async def staff_person(db: AsyncSession, *, superuser: bool = False, **kwargs: Any):
    user = await make_user(db, superuser=superuser)
    if not superuser:
        role, _ = await make_role_with_permission(db, "user.manage")
        await assign_role(db, user=user, role=role)
    return await sign_in(db, user, **kwargs)


async def add_passkey(client, person: Person, device: SoftwareAuthenticator):
    options = await client.post(f"{BASE}/register/options", headers=person.headers)
    assert options.status_code == 200, options.text
    body = options.json()
    return await client.post(
        f"{BASE}/register/verify",
        headers=person.headers,
        json={
            "ceremony_token": body["ceremony_token"],
            "credential": device.create(body["options"]),
        },
    )


async def sign_in_with(client, device: SoftwareAuthenticator, **kwargs: Any):
    options = (await client.post(f"{BASE}/sign-in/options")).json()
    return await client.post(
        f"{BASE}/sign-in/verify",
        json={
            "ceremony_token": options["ceremony_token"],
            "credential": device.get(options["options"], **kwargs),
        },
    )


async def pass_two_step(
    db: AsyncSession, person: Person, passkey_id: str, *, tied: bool = True
) -> None:
    """Mark the person's session as two-step verified by that passkey, as a passkey
    second step does (a mailbox-only session never changes an account's factors)."""
    person.row.mfa_verified_at = utc_now()
    person.row.mfa_method = "passkey" if tied else "totp"
    person.row.mfa_credential_id = uuid.UUID(passkey_id) if tied else None
    db.add(person.row)
    await db.commit()


async def audit_actions(db: AsyncSession, user: User) -> list[str]:
    return list(
        await db.scalars(
            select(AuditEntry.action).where(
                AuditEntry.record_type == "account_security",
                AuditEntry.record_id == str(user.id),
            )
        )
    )


async def stored(db: AsyncSession, user: User) -> PasskeyCredential:
    return (
        await db.scalars(
            select(PasskeyCredential)
            .where(PasskeyCredential.user_id == user.id)
            .execution_options(populate_existing=True)
        )
    ).one()


# --- Flags and the pilot -------------------------------------------------------------


async def test_every_route_is_404_while_the_flag_is_off(
    async_client, db_async: AsyncSession
) -> None:
    flag = await db_async.scalar(
        select(FeatureFlag).where(FeatureFlag.key == "passkeys")
    )
    flag.enabled = False
    await db_async.commit()
    flag_service.clear_cache()
    person = await pilot_person(db_async)
    for method, path in (
        ("post", "/sign-in/options"),
        ("post", "/sign-in/verify"),
        ("post", "/register/options"),
        ("post", "/register/verify"),
        ("get", ""),
        ("get", "/eligibility"),
        ("delete", f"/{uuid.uuid4()}"),
        ("patch", f"/{uuid.uuid4()}"),
    ):
        response = await async_client.request(
            method.upper(), f"{BASE}{path}", headers=person.headers, json={}
        )
        assert response.status_code == 404, path


async def test_eligibility_is_true_for_a_pilot_member(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    response = await async_client.get(f"{BASE}/eligibility", headers=person.headers)
    assert response.status_code == 200, response.text
    assert response.json() == {"can_register": True}


async def test_eligibility_is_false_outside_the_pilot(
    async_client, db_async: AsyncSession
) -> None:
    person = await sign_in(db_async, await make_user(db_async))
    response = await async_client.get(f"{BASE}/eligibility", headers=person.headers)
    assert response.status_code == 200, response.text
    assert response.json() == {"can_register": False}


async def test_setting_the_pilot_flag_to_everyone_offers_passkeys_to_any_account(
    async_client, db_async: AsyncSession
) -> None:
    """The owner's switch (#3756): ``passkeys-pilot`` audience ``everyone`` ends the
    pilot, and an ordinary account then may register; turning it off reverses it."""
    person = await sign_in(db_async, await make_user(db_async))
    db_async.add(
        FeatureFlag(key="passkeys-pilot", enabled=True, audience={"everyone": True})
    )
    await db_async.commit()
    flag_service.clear_cache()
    response = await async_client.get(f"{BASE}/eligibility", headers=person.headers)
    assert response.json() == {"can_register": True}

    flag = await db_async.scalar(
        select(FeatureFlag).where(FeatureFlag.key == "passkeys-pilot")
    )
    flag.enabled = False
    await db_async.commit()
    flag_service.clear_cache()
    response = await async_client.get(f"{BASE}/eligibility", headers=person.headers)
    assert response.json() == {"can_register": False}


async def test_the_flag_needs_everyone_restricted_by_environment(
    db_async: AsyncSession,
) -> None:
    flag = await db_async.scalar(
        select(FeatureFlag).where(FeatureFlag.key == "passkeys")
    )
    flag.audience = {"environments": ["local"]}
    await db_async.commit()
    flag_service.clear_cache()
    assert not await flag_service.is_enabled(db_async, "passkeys")
    flag.audience = {
        "everyone": True,
        "environments": ["local", "staging", "production"],
    }
    await db_async.commit()
    flag_service.clear_cache()
    assert await flag_service.is_enabled(db_async, "passkeys")


async def test_a_person_outside_the_pilot_gets_the_generic_failure(
    async_client, db_async: AsyncSession
) -> None:
    person = await sign_in(db_async, await make_user(db_async))
    response = await async_client.post(
        f"{BASE}/register/options", headers=person.headers
    )
    assert response.status_code == 400
    assert response.json()["detail"] == GENERIC


async def test_barrels_organisation_membership_is_not_the_pilot(
    async_client, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    db_async.add(
        FeatureFlag(
            key="passkeys-pilot",
            enabled=True,
            audience={"organisation_ids": ["barrels"]},
        )
    )
    await db_async.commit()
    flag_service.clear_cache()
    person = await sign_in(db_async, user)
    response = await async_client.post(
        f"{BASE}/register/options", headers=person.headers
    )
    assert response.status_code == 400


# --- Make and sign in ------------------------------------------------------------------


async def test_make_then_sign_in_opens_an_account_session(
    async_client, db_async: AsyncSession, notices
) -> None:
    person = await pilot_person(db_async)
    device = authenticator()
    made = await add_passkey(async_client, person, device)
    assert made.status_code == 201, made.text
    assert made.json()["recovery_codes"] is None
    assert notices == [account_notices.Change.PASSKEY_ADDED]
    assert "passkey_added" in await audit_actions(db_async, person.user)

    signed = await sign_in_with(async_client, device)
    assert signed.status_code == 200, signed.text
    body = signed.json()
    assert body["user"]["id"] == str(person.user.id)
    assert body["session_token"]
    assert body["access_token"]
    assert body["session"]["app_name"] == "auth"
    assert "passkey_sign_in" in await audit_actions(db_async, person.user)
    assert (await stored(db_async, person.user)).sign_count == 1

    listed = await async_client.get(BASE, headers=person.headers)
    assert [item["id"] for item in listed.json()] == [made.json()["passkey"]["id"]]
    assert "public_key" not in json.dumps(listed.json())


async def test_the_options_follow_the_adr(async_client, db_async: AsyncSession) -> None:
    person = await pilot_person(db_async)
    options = (
        await async_client.post(f"{BASE}/register/options", headers=person.headers)
    ).json()["options"]
    assert options["rp"]["id"] == auth_settings.PASSKEY_RP_ID
    assert options["attestation"] == "none"
    selection = options["authenticatorSelection"]
    assert selection["residentKey"] == "required"
    assert selection["userVerification"] == "required"
    algs = [item["alg"] for item in options["pubKeyCredParams"]]
    assert algs == [-7, -257]
    handle = options["user"]["id"]
    assert str(person.user.id) not in handle
    assert person.user.email not in handle
    sign_in_options = (await async_client.post(f"{BASE}/sign-in/options")).json()
    assert sign_in_options["options"]["userVerification"] == "required"
    assert not sign_in_options["options"].get("allowCredentials")


@pytest.mark.parametrize(
    "tamper",
    [
        {"origin": "https://evil.example"},
        {"origin": "https://auth.barrels.gd.evil.example"},
        {"rp_id": "evil.example"},
        {"verified": False},
        {"cross_origin": True},
    ],
)
async def test_a_bad_make_is_one_generic_400_and_spends_the_challenge(
    async_client, db_async: AsyncSession, tamper: dict[str, Any]
) -> None:
    person = await pilot_person(db_async)
    device = authenticator()
    options = (
        await async_client.post(f"{BASE}/register/options", headers=person.headers)
    ).json()
    body = {
        "ceremony_token": options["ceremony_token"],
        "credential": device.create(options["options"], **tamper),
    }
    refused = await async_client.post(
        f"{BASE}/register/verify", headers=person.headers, json=body
    )
    assert refused.status_code == 400
    assert refused.json()["detail"] == GENERIC
    body["credential"] = device.create(options["options"])
    retried = await async_client.post(
        f"{BASE}/register/verify", headers=person.headers, json=body
    )
    assert retried.status_code == 400
    assert (await db_async.scalars(select(PasskeyCredential))).first() is None


@pytest.mark.parametrize(
    "tamper",
    [
        {"origin": "https://evil.example"},
        {"rp_id": "evil.example"},
        {"verified": False},
        {"cross_origin": True},
        {"user_handle": b"someone-elses-handle-01"},
    ],
)
async def test_a_bad_assertion_is_the_same_generic_400(
    async_client, db_async: AsyncSession, tamper: dict[str, Any]
) -> None:
    person = await pilot_person(db_async)
    device = authenticator()
    assert (await add_passkey(async_client, person, device)).status_code == 201
    refused = await sign_in_with(async_client, device, **tamper)
    assert refused.status_code == 400
    assert refused.json()["detail"] == GENERIC


async def test_a_replayed_challenge_is_refused(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    device = authenticator()
    await add_passkey(async_client, person, device)
    options = (await async_client.post(f"{BASE}/sign-in/options")).json()
    body = {
        "ceremony_token": options["ceremony_token"],
        "credential": device.get(options["options"]),
    }
    assert (
        await async_client.post(f"{BASE}/sign-in/verify", json=body)
    ).status_code == 200
    replay = await async_client.post(f"{BASE}/sign-in/verify", json=body)
    assert replay.status_code == 400


async def test_an_expired_challenge_is_refused(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    device = authenticator()
    await add_passkey(async_client, person, device)
    options = (await async_client.post(f"{BASE}/sign-in/options")).json()
    for challenge in await db_async.scalars(select(AuthChallenge)):
        challenge.expires_at = utc_now() - timedelta(seconds=1)
    await db_async.commit()
    refused = await async_client.post(
        f"{BASE}/sign-in/verify",
        json={
            "ceremony_token": options["ceremony_token"],
            "credential": device.get(options["options"]),
        },
    )
    assert refused.status_code == 400


async def test_another_browsers_token_is_refused(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    device = authenticator()
    await add_passkey(async_client, person, device)
    mine = (await async_client.post(f"{BASE}/sign-in/options")).json()
    other = (await async_client.post(f"{BASE}/sign-in/options")).json()
    refused = await async_client.post(
        f"{BASE}/sign-in/verify",
        json={
            "ceremony_token": other["ceremony_token"],
            # Signed for the first browser's challenge: the token's challenge differs.
            "credential": device.get(mine["options"]),
        },
    )
    assert refused.status_code == 400
    forged = await async_client.post(
        f"{BASE}/sign-in/verify",
        json={
            "ceremony_token": "x" * 48,
            "credential": device.get(mine["options"]),
        },
    )
    assert forged.status_code == 400


async def test_a_make_ceremony_is_bound_to_the_session_that_started_it(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    second = await sign_in(db_async, person.user)
    device = authenticator()
    options = (
        await async_client.post(f"{BASE}/register/options", headers=person.headers)
    ).json()
    refused = await async_client.post(
        f"{BASE}/register/verify",
        headers=second.headers,
        json={
            "ceremony_token": options["ceremony_token"],
            "credential": device.create(options["options"]),
        },
    )
    assert refused.status_code == 400


async def test_an_unknown_credential_is_refused(async_client) -> None:
    refused = await sign_in_with(async_client, authenticator())
    assert refused.status_code == 400
    assert refused.json()["detail"] == GENERIC


async def test_a_person_who_leaves_the_pilot_is_refused_without_a_hint(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    device = authenticator()
    await add_passkey(async_client, person, device)
    flag = await db_async.scalar(
        select(FeatureFlag).where(FeatureFlag.key == "passkeys-pilot")
    )
    flag.enabled = False
    await db_async.commit()
    flag_service.clear_cache()
    refused = await sign_in_with(async_client, device)
    assert refused.status_code == 400
    assert refused.json()["detail"] == GENERIC
    assert (await stored(db_async, person.user)).sign_count == 0


async def test_a_passkey_does_not_skip_the_authenticator_of_an_ordinary_account(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    device = authenticator()
    await add_passkey(async_client, person, device)
    person.user.totp_enabled = True
    db_async.add(person.user)
    await db_async.commit()
    refused = await sign_in_with(async_client, device)
    assert refused.status_code == 400
    assert "Two-factor" in refused.json()["detail"]
    # The page learns it must ask for the code (the challenge is spent: fresh ceremony).
    assert refused.json()["code"] == "totp_code_required"


# --- Sign count ---------------------------------------------------------------------------


async def test_a_sign_count_going_backwards_disables_the_credential(
    async_client, db_async: AsyncSession, notices
) -> None:
    person = await pilot_person(db_async)
    device = authenticator()
    await add_passkey(async_client, person, device)
    notices.clear()
    assert (await sign_in_with(async_client, device, sign_count=5)).status_code == 200
    row = await stored(db_async, person.user)
    row.last_used_at = utc_now() - timedelta(minutes=5)
    await db_async.commit()
    # A session this passkey verified: the disable takes its stamps back.
    person.row.mfa_verified_at = utc_now()
    person.row.mfa_method = "passkey"
    person.row.mfa_credential_id = row.id
    person.row.step_up_verified_at = utc_now()
    person.row.step_up_credential_id = row.id
    db_async.add(person.row)
    await db_async.commit()

    refused = await sign_in_with(async_client, device, sign_count=3)
    assert refused.status_code == 400
    row = await stored(db_async, person.user)
    assert row.disabled_at is not None
    assert "passkey_clone" in await audit_actions(db_async, person.user)
    assert notices == [account_notices.Change.PASSKEY_REFUSED]
    await db_async.refresh(person.row)
    assert person.row.mfa_verified_at is None
    assert person.row.mfa_method is None
    assert person.row.step_up_verified_at is None
    assert (await sign_in_with(async_client, device, sign_count=9)).status_code == 400
    assert person.row.revoked_at is not None
    again = await sign_in(db_async, person.user)
    listed = await async_client.get(BASE, headers=again.headers)
    assert listed.json()[0]["disabled"] is True


async def test_an_equal_sign_count_is_a_clone(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    device = authenticator()
    await add_passkey(async_client, person, device)
    assert (await sign_in_with(async_client, device, sign_count=4)).status_code == 200
    row = await stored(db_async, person.user)
    row.last_used_at = utc_now() - timedelta(minutes=5)
    await db_async.commit()
    assert (await sign_in_with(async_client, device, sign_count=4)).status_code == 400
    assert (await stored(db_async, person.user)).disabled_at is not None


async def test_zero_counts_are_accepted_for_passkeys_that_never_count(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    device = authenticator()
    await add_passkey(async_client, person, device)
    for _ in range(2):
        assert (
            await sign_in_with(async_client, device, sign_count=0)
        ).status_code == 200


async def test_a_late_arrival_gets_one_exception_per_stored_write(
    async_client, db_async: AsyncSession, notices
) -> None:
    person = await pilot_person(db_async)
    device = authenticator()
    await add_passkey(async_client, person, device)
    assert (await sign_in_with(async_client, device, sign_count=5)).status_code == 200
    notices.clear()
    # Written seconds ago, count lower: only that sign-in is refused, the passkey stays.
    late = await sign_in_with(async_client, device, sign_count=4)
    assert late.status_code == 400
    row = await stored(db_async, person.user)
    assert row.disabled_at is None
    assert row.tolerance_used is True
    assert notices == [account_notices.Change.PASSKEY_REFUSED]
    assert "passkey_failed" in await audit_actions(db_async, person.user)
    # The next refusal against the same stored write disables it.
    assert (await sign_in_with(async_client, device, sign_count=3)).status_code == 400
    assert (await stored(db_async, person.user)).disabled_at is not None


async def test_a_good_sign_in_renews_the_exception(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    device = authenticator()
    await add_passkey(async_client, person, device)
    assert (await sign_in_with(async_client, device, sign_count=5)).status_code == 200
    assert (await sign_in_with(async_client, device, sign_count=4)).status_code == 400
    assert (await sign_in_with(async_client, device, sign_count=6)).status_code == 200
    row = await stored(db_async, person.user)
    assert row.tolerance_used is False
    assert row.disabled_at is None


async def test_a_changed_backup_eligible_flag_disables_the_credential(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    device = authenticator(backup_eligible=False)
    await add_passkey(async_client, person, device)
    refused = await sign_in_with(async_client, device, backup_eligible=True)
    assert refused.status_code == 400
    assert (await stored(db_async, person.user)).disabled_at is not None
    assert "passkey_clone" in await audit_actions(db_async, person.user)


# --- Fresh proof, list, rename, remove -----------------------------------------------------


async def test_adding_needs_a_sign_in_from_the_last_ten_minutes(
    async_client, db_async: AsyncSession, notices
) -> None:
    person = await pilot_person(db_async, minutes_ago=11)
    response = await async_client.post(
        f"{BASE}/register/options", headers=person.headers
    )
    assert response.status_code == 403
    assert response.json()["code"] == "recent_sign_in_required"
    assert notices == []


async def test_removing_needs_fresh_proof_and_sends_one_notice(
    async_client, db_async: AsyncSession, notices
) -> None:
    person = await pilot_person(db_async)
    made = await add_passkey(async_client, person, authenticator())
    passkey_id = made.json()["passkey"]["id"]
    notices.clear()
    person.row.signed_in_at = utc_now() - timedelta(minutes=11)
    db_async.add(person.row)
    await db_async.commit()
    stale = await async_client.delete(f"{BASE}/{passkey_id}", headers=person.headers)
    assert stale.status_code == 403
    assert stale.json()["code"] == "recent_sign_in_required"
    assert notices == []

    person.row.signed_in_at = utc_now()
    db_async.add(person.row)
    await db_async.commit()
    removed = await async_client.delete(f"{BASE}/{passkey_id}", headers=person.headers)
    assert removed.status_code == 200
    assert notices == [account_notices.Change.PASSKEY_REMOVED]
    assert "passkey_removed" in await audit_actions(db_async, person.user)
    assert (await async_client.get(BASE, headers=person.headers)).json() == []


async def test_removing_takes_back_exactly_the_stamps_it_gave(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    made = await add_passkey(async_client, person, authenticator())
    passkey_id = uuid.UUID(made.json()["passkey"]["id"])
    verified = await sign_in(db_async, person.user)
    other = await sign_in(db_async, person.user)
    stepped = await sign_in(db_async, person.user)
    now = utc_now()
    verified.row.mfa_verified_at = now
    verified.row.mfa_method = "passkey"
    verified.row.mfa_credential_id = passkey_id
    other.row.mfa_verified_at = now
    other.row.mfa_method = "totp"
    stepped.row.mfa_verified_at = now
    stepped.row.mfa_credential_id = uuid.uuid4()
    stepped.row.step_up_verified_at = now
    stepped.row.step_up_credential_id = passkey_id
    db_async.add_all([verified.row, other.row, stepped.row])
    await db_async.commit()

    removed = await async_client.delete(f"{BASE}/{passkey_id}", headers=person.headers)
    assert removed.status_code == 200
    for row in (verified.row, other.row, stepped.row):
        await db_async.refresh(row)
    assert verified.row.mfa_verified_at is None
    assert verified.row.mfa_method is None
    # Another factor's stamp stays.
    assert other.row.mfa_verified_at is not None
    assert other.row.mfa_method == "totp"
    # Either column naming the passkey takes both stamps.
    assert stepped.row.mfa_verified_at is None
    assert stepped.row.step_up_verified_at is None


async def test_someone_elses_passkey_is_404_to_rename_and_remove(
    async_client, db_async: AsyncSession
) -> None:
    owner = await pilot_person(db_async)
    made = await add_passkey(async_client, owner, authenticator())
    passkey_id = made.json()["passkey"]["id"]
    intruder = await pilot_person(db_async)
    assert (
        await async_client.delete(f"{BASE}/{passkey_id}", headers=intruder.headers)
    ).status_code == 404
    assert (
        await async_client.patch(
            f"{BASE}/{passkey_id}", headers=intruder.headers, json={"nickname": "x"}
        )
    ).status_code == 404
    assert (await async_client.get(BASE, headers=intruder.headers)).json() == []


async def test_renaming_needs_only_the_session(
    async_client, db_async: AsyncSession, notices
) -> None:
    person = await pilot_person(db_async)
    made = await add_passkey(async_client, person, authenticator())
    person.row.signed_in_at = utc_now() - timedelta(days=3)
    db_async.add(person.row)
    await db_async.commit()
    notices.clear()
    renamed = await async_client.patch(
        f"{BASE}/{made.json()['passkey']['id']}",
        headers=person.headers,
        json={"nickname": "Work laptop"},
    )
    assert renamed.status_code == 200
    assert renamed.json()["nickname"] == "Work laptop"
    assert "passkey_renamed" in await audit_actions(db_async, person.user)
    assert notices == []


async def test_a_passkey_cannot_be_added_twice(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    device = authenticator()
    await add_passkey(async_client, person, device)
    again = await async_client.post(f"{BASE}/register/options", headers=person.headers)
    excluded = again.json()["options"]["excludeCredentials"]
    assert len(excluded) == 1
    refused = await async_client.post(
        f"{BASE}/register/verify",
        headers=person.headers,
        json={
            "ceremony_token": again.json()["ceremony_token"],
            "credential": device.create(again.json()["options"]),
        },
    )
    assert refused.status_code == 400
    assert len((await async_client.get(BASE, headers=person.headers)).json()) == 1


# --- Privileged staff ------------------------------------------------------------------------


async def test_the_first_passkey_of_staff_needs_an_emailed_code_session(
    async_client, db_async: AsyncSession
) -> None:
    person = await staff_person(db_async)
    refused = await async_client.post(
        f"{BASE}/register/options", headers=person.headers
    )
    assert refused.status_code == 403
    assert refused.json()["code"] == "mailbox_proof_required"


async def test_the_first_passkey_of_staff_issues_recovery_codes_and_ends_other_sessions(
    async_client, db_async: AsyncSession, monkeypatch
) -> None:
    alerts: list[str] = []
    from src.auth import devices

    monkeypatch.setattr(
        devices,
        "schedule_authenticator_added_alert",
        lambda *, email_to, **_kwargs: alerts.append(email_to),
    )
    person = await staff_person(db_async, mailbox=True)
    elsewhere = await sign_in(db_async, person.user)
    made = await add_passkey(async_client, person, authenticator())
    assert made.status_code == 201, made.text
    codes = made.json()["recovery_codes"]
    assert len(codes) == 8
    assert len(set(codes)) == 8
    await db_async.refresh(person.user)
    assert len(person.user.mfa_recovery_hashes) == 8
    assert codes[0] not in person.user.mfa_recovery_hashes
    await db_async.refresh(elsewhere.row)
    assert elsewhere.row.revoked_at is not None
    await db_async.refresh(person.row)
    assert person.row.revoked_at is None
    assert alerts == [person.user.email]


async def test_a_superuser_gets_no_recovery_codes_from_a_passkey(
    async_client, db_async: AsyncSession
) -> None:
    person = await staff_person(db_async, superuser=True, mailbox=True)
    made = await add_passkey(async_client, person, authenticator())
    assert made.status_code == 201
    assert made.json()["recovery_codes"] is None


async def test_a_passkey_sign_in_records_how_staff_passed_two_step(
    async_client, db_async: AsyncSession
) -> None:
    person = await staff_person(db_async, mailbox=True)
    device = authenticator()
    await add_passkey(async_client, person, device)
    signed = await sign_in_with(async_client, device)
    assert signed.status_code == 200, signed.text
    row = await db_async.get(LoginSession, uuid.UUID(signed.json()["session"]["id"]))
    credential = await stored(db_async, person.user)
    assert row.mfa_verified_at is not None
    assert row.mfa_method == "passkey"
    assert row.mfa_credential_id == credential.id


async def test_where_two_step_is_required_a_fresh_code_alone_cannot_change_passkeys(
    async_client, db_async: AsyncSession, monkeypatch
) -> None:
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    person = await staff_person(db_async, mailbox=True)
    device = authenticator()
    assert (await add_passkey(async_client, person, device)).status_code == 201
    # A new emailed-code session has not passed two-step: refused, though fresh.
    fresh = await sign_in(db_async, person.user, mailbox=True)
    refused = await async_client.post(f"{BASE}/register/options", headers=fresh.headers)
    assert refused.status_code == 403
    assert refused.json()["code"] == "two_step_session_required"
    # The passkey sign-in session passed it.
    signed = await sign_in_with(async_client, device)
    headers = {"Authorization": f"Bearer {signed.json()['access_token']}"}
    allowed = await async_client.post(f"{BASE}/register/options", headers=headers)
    assert allowed.status_code == 200, allowed.text


async def test_a_privileged_account_cannot_remove_its_last_second_factor(
    async_client, db_async: AsyncSession
) -> None:
    person = await staff_person(db_async, mailbox=True)
    made = await add_passkey(async_client, person, authenticator())
    await pass_two_step(db_async, person, made.json()["passkey"]["id"])
    removed = await async_client.delete(
        f"{BASE}/{made.json()['passkey']['id']}", headers=person.headers
    )
    assert removed.status_code == 409


# --- Account lifecycle and limits -----------------------------------------------------------


async def test_deleting_access_material_deletes_the_passkeys(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    await add_passkey(async_client, person, authenticator())
    await revoke_access_material(db_async, person.user)
    await db_async.commit()
    left = await db_async.scalars(
        select(PasskeyCredential).where(PasskeyCredential.user_id == person.user.id)
    )
    assert left.first() is None


async def test_account_deletion_removes_the_passkeys_and_an_email_change_keeps_them(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    await add_passkey(async_client, person, authenticator())
    person.user.email = f"changed-{uuid.uuid4().hex[:8]}@example.com"
    db_async.add(person.user)
    await db_async.commit()
    assert (await stored(db_async, person.user)).user_id == person.user.id
    await service.delete_user(session=db_async, user=person.user)
    await db_async.commit()
    left = await db_async.scalars(
        select(PasskeyCredential).where(PasskeyCredential.user_id == person.user.id)
    )
    assert left.first() is None


async def test_failed_verifications_lock_the_account_with_the_same_400(
    async_client, db_async: AsyncSession, monkeypatch
) -> None:
    monkeypatch.setattr(
        passkey_fail_account_limit, "_client", FakeAsyncRedis(decode_responses=True)
    )
    monkeypatch.setattr(passkey_fail_account_limit, "_enabled", True)
    person = await pilot_person(db_async)
    device = authenticator()
    await add_passkey(async_client, person, device)
    for _ in range(10):
        refused = await sign_in_with(
            async_client, device, origin="https://evil.example"
        )
        assert refused.status_code == 400
    locked = await sign_in_with(async_client, device)
    assert locked.status_code == 400
    assert locked.json()["detail"] == GENERIC


async def test_requests_without_a_valid_challenge_and_credential_count_nothing(
    async_client, monkeypatch
) -> None:
    fake = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(passkey_fail_account_limit, "_client", fake)
    monkeypatch.setattr(passkey_fail_account_limit, "_enabled", True)
    for _ in range(12):
        await sign_in_with(async_client, authenticator())
        await async_client.post(
            f"{BASE}/sign-in/verify",
            json={"ceremony_token": "x" * 48, "credential": {}},
        )
    assert await fake.keys("*") == []


async def test_makes_are_limited_per_account(
    async_client, db_async: AsyncSession, monkeypatch
) -> None:
    monkeypatch.setattr(
        passkey_make_limit, "_client", FakeAsyncRedis(decode_responses=True)
    )
    monkeypatch.setattr(passkey_make_limit, "_enabled", True)
    person = await pilot_person(db_async)
    for _ in range(10):
        assert (
            await async_client.post(f"{BASE}/register/options", headers=person.headers)
        ).status_code == 200
    assert (
        await async_client.post(f"{BASE}/register/options", headers=person.headers)
    ).status_code == 429


async def test_no_credential_data_reaches_logs(
    async_client, db_async: AsyncSession, caplog
) -> None:
    caplog.set_level("DEBUG")
    person = await pilot_person(db_async)
    device = authenticator()
    await add_passkey(async_client, person, device)
    await sign_in_with(async_client, device, origin="https://evil.example")
    from webauthn.helpers import bytes_to_base64url

    assert bytes_to_base64url(device.credential_id) not in caplog.text


# --- Review fixes (sessions, locks, superuser) ---------------------------------------------


async def test_a_passkey_stamp_is_refused_once_the_person_is_a_superuser(
    async_client, db_async: AsyncSession, monkeypatch
) -> None:
    from cryptography.fernet import Fernet

    from src.auth import totp
    from src.auth.privileged_mfa import require_mfa_session
    from src.exceptions import AuthorizationError

    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )
    person = await staff_person(db_async, mailbox=True)
    device = authenticator()
    await add_passkey(async_client, person, device)
    signed = await sign_in_with(async_client, device)
    row = await db_async.get(LoginSession, uuid.UUID(signed.json()["session"]["id"]))
    assert row.mfa_method == "passkey"
    # Give the account an authenticator so only the stamp's origin is in question.
    person.user.totp_secret = totp.encrypt_secret("JBSWY3DPEHPK3PXP")
    person.user.totp_enabled = True
    db_async.add(person.user)
    await db_async.commit()
    await require_mfa_session(db_async, person.user, login_session=row, app_key=None)
    person.user.is_superuser = True
    db_async.add(person.user)
    await db_async.commit()
    with pytest.raises(AuthorizationError):
        await require_mfa_session(
            db_async, person.user, login_session=row, app_key=None
        )


async def test_a_removal_ends_the_sessions_the_passkey_opened(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    device = authenticator()
    made = await add_passkey(async_client, person, device)
    signed = await sign_in_with(async_client, device)
    opened = await db_async.get(LoginSession, uuid.UUID(signed.json()["session"]["id"]))
    credential = await stored(db_async, person.user)
    assert opened.sign_in_credential_id == credential.id
    removed = await async_client.delete(
        f"{BASE}/{made.json()['passkey']['id']}", headers=person.headers
    )
    assert removed.status_code == 200
    await db_async.refresh(opened)
    assert opened.revoked_at is not None
    await db_async.refresh(person.row)
    assert person.row.revoked_at is None


async def test_a_clone_ends_the_sessions_the_passkey_opened(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    device = authenticator()
    await add_passkey(async_client, person, device)
    signed = await sign_in_with(async_client, device, sign_count=5)
    opened = await db_async.get(LoginSession, uuid.UUID(signed.json()["session"]["id"]))
    row = await stored(db_async, person.user)
    row.last_used_at = utc_now() - timedelta(minutes=5)
    await db_async.commit()
    assert (await sign_in_with(async_client, device, sign_count=2)).status_code == 400
    await db_async.refresh(opened)
    assert opened.revoked_at is not None


async def test_the_sign_in_session_is_saved_with_the_count_in_one_commit(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    device = authenticator()
    await add_passkey(async_client, person, device)
    signed = await sign_in_with(async_client, device)
    assert signed.status_code == 200
    credential = await stored(db_async, person.user)
    opened = await db_async.get(LoginSession, uuid.UUID(signed.json()["session"]["id"]))
    assert credential.sign_count == 1
    assert opened.sign_in_credential_id == credential.id


async def test_two_removals_cannot_take_a_privileged_accounts_last_two_passkeys(
    async_client, db_async: AsyncSession
) -> None:
    import asyncio

    person = await staff_person(db_async, mailbox=True)
    first = await add_passkey(async_client, person, authenticator())
    assert first.status_code == 201
    await pass_two_step(db_async, person, first.json()["passkey"]["id"], tied=False)
    second = await add_passkey(async_client, person, authenticator())
    assert second.status_code == 201, second.text
    ids = [first.json()["passkey"]["id"], second.json()["passkey"]["id"]]
    results = await asyncio.gather(
        *[
            async_client.delete(f"{BASE}/{passkey_id}", headers=person.headers)
            for passkey_id in ids
        ]
    )
    assert sorted(response.status_code for response in results) == [200, 409]
    assert len((await async_client.get(BASE, headers=person.headers)).json()) == 1


async def test_a_superuser_with_a_passkey_stamp_cannot_change_passkeys(
    async_client, db_async: AsyncSession
) -> None:
    person = await staff_person(db_async, mailbox=True)
    assert (await add_passkey(async_client, person, authenticator())).status_code == 201
    person.user.is_superuser = True
    person.row.mfa_verified_at = utc_now()
    person.row.mfa_method = "passkey"
    db_async.add_all([person.user, person.row])
    await db_async.commit()
    refused = await async_client.post(
        f"{BASE}/register/options", headers=person.headers
    )
    assert refused.status_code == 403
    assert refused.json()["code"] == "two_step_session_required"


async def test_a_nickname_with_a_null_character_is_a_validation_error(
    async_client, db_async: AsyncSession
) -> None:
    person = await pilot_person(db_async)
    made = await add_passkey(async_client, person, authenticator())
    renamed = await async_client.patch(
        f"{BASE}/{made.json()['passkey']['id']}",
        headers=person.headers,
        json={"nickname": "bad\u0000name"},
    )
    assert renamed.status_code == 422
    options = (
        await async_client.post(f"{BASE}/register/options", headers=person.headers)
    ).json()
    refused = await async_client.post(
        f"{BASE}/register/verify",
        headers=person.headers,
        json={
            "ceremony_token": options["ceremony_token"],
            "credential": authenticator().create(options["options"]),
            "nickname": "bad\u0000name",
        },
    )
    assert refused.status_code == 422


async def test_a_confirm_stamp_does_not_open_passkey_changes(
    async_client, db_async: AsyncSession, notices
) -> None:
    """A staff member whose only second factor is a passkey can "confirm it's you"
    with an emailed code alone. That stamp lets them delete the account, but must not
    let the mailbox add or remove a passkey (ADR-0082 decision 7)."""
    person = await pilot_person(db_async)
    made = await add_passkey(async_client, person, authenticator())
    passkey_id = made.json()["passkey"]["id"]
    notices.clear()
    person.row.signed_in_at = utc_now() - timedelta(minutes=11)
    person.row.step_up_verified_at = utc_now()
    db_async.add(person.row)
    await db_async.commit()

    added = await async_client.post(f"{BASE}/register/options", headers=person.headers)
    assert added.status_code == 403
    assert added.json()["code"] == "recent_sign_in_required"
    removed = await async_client.delete(f"{BASE}/{passkey_id}", headers=person.headers)
    assert removed.status_code == 403
    assert removed.json()["code"] == "recent_sign_in_required"
    assert notices == []
    assert len((await async_client.get(BASE, headers=person.headers)).json()) == 1


async def test_a_revoked_session_cannot_save_a_passkey_after_the_route_check(
    async_client, db_async: AsyncSession
) -> None:
    """The route checks the session is live, then the account lock is taken. A sign-out
    in between must still stop the passkey (CodeRabbit 4858361623)."""
    from src.auth.passkeys import service as passkey_service
    from src.auth.passkeys.schemas import PasskeyRegisterVerify
    from src.exceptions import AppException

    person = await pilot_person(db_async)
    options = (
        await async_client.post(f"{BASE}/register/options", headers=person.headers)
    ).json()
    body = PasskeyRegisterVerify(
        ceremony_token=options["ceremony_token"],
        credential=authenticator().create(options["options"]),
    )
    person.row.revoked_at = utc_now()
    db_async.add(person.row)
    await db_async.commit()
    with pytest.raises(AppException) as refused:
        await passkey_service.registration_verify(
            db_async, person.user, person.headers["Authorization"][7:], body
        )
    assert refused.value.status_code == 403
    rows = await db_async.scalars(
        select(PasskeyCredential).where(PasskeyCredential.user_id == person.user.id)
    )
    assert rows.all() == []
