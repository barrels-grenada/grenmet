"""An administrator brings a closed account back (#5140)."""

import uuid
from datetime import timedelta

import httpx
import pyotp
import pytest
from cryptography.fernet import Fernet
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import app_service, closures, modern_service, service, totp
from src.auth.account_security import recovery_hash
from src.auth.closure_models import AccountClosure
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.modern_models import ExternalIdentity
from src.auth.permissions import seed_permissions_and_roles_async
from src.auth.schemas import UserUpdateMe
from src.config import settings
from src.notifications.models import OutboundEmail
from src.organisations import grants
from src.utils.datetime import utc_now
from tests.auth.closure_support import (
    AUTH,
    CLOSED,
    CODE,
    close,
    closure_of,
    mails,
    prove,
    sign_in,
)
from tests.auth.test_step_up import make_admin
from tests.auth.test_superuser_invitation import BASE as INVITATIONS
from tests.auth.test_superuser_invitation import (
    invite,
    mailed_token,
    superuser_headers,
)
from tests.email_change_proof import code_for
from tests.factories import make_user

OFF_SUBJECT = "Two-step verification was turned off"


@pytest.fixture
def new_address() -> str:
    # One for each test: code requests are counted for the address.
    return f"{uuid.uuid4().hex}@example.com"


@pytest.fixture(autouse=True)
def _setup(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )
    monkeypatch.setattr(app_service, "new_code", lambda: CODE)


async def _closed(client: httpx.AsyncClient, db: AsyncSession) -> tuple[User, str]:
    """A closed account that uses an authenticator, and the authenticator's secret."""
    user = await make_user(db)
    user.email_verified_at = utc_now()
    await db.commit()
    await close(client, user)
    secret = pyotp.random_base32()
    user.totp_secret = totp.encrypt_secret(secret)
    user.totp_enabled = True
    user.mfa_recovery_hashes = ["hash"]
    await db.commit()
    return user, secret


async def _change(
    client: httpx.AsyncClient, db: AsyncSession, user: User, **body: object
) -> tuple[httpx.Response, User]:
    admin = await make_admin(db, superuser=True, stepped_up=True)
    answer = await client.patch(
        f"{AUTH}/users/{user.id}", headers=admin.headers, json=body
    )
    await db.refresh(user)
    return answer, admin.user


async def _restored(
    client: httpx.AsyncClient, db: AsyncSession, user: User, **body: object
) -> tuple[httpx.Response, User]:
    """The restore as both consoles send it."""
    closing = str((await closure_of(db, user)).id)
    return await _change(
        client, db, user, is_active=True, restore_closure_id=closing, **body
    )


async def _code_sign_in(
    client: httpx.AsyncClient, email: str, **body: object
) -> httpx.Response:
    asked = await client.post(f"{AUTH}/email-code/start", json={"email": email})
    assert asked.status_code == 200, asked.text
    return await client.post(
        f"{AUTH}/email-code/verify", json={"email": email, "code": CODE, **body}
    )


async def _told(db: AsyncSession, subject: str) -> set[str]:
    rows = await db.scalars(
        select(OutboundEmail.to_email).where(OutboundEmail.subject == subject)
    )
    return {str(row) for row in rows}


async def test_the_authenticator_stays_unless_the_administrator_asks(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user, secret = await _closed(async_client, db_async)

    answer, _ = await _restored(async_client, db_async, user)

    assert answer.status_code == 200, answer.text
    assert (await closure_of(db_async, user)).outcome == "restored"
    assert (user.totp_enabled, user.mfa_recovery_hashes) == (True, ["hash"])
    # Whoever closed it may know the password; the mailbox alone is not enough either.
    assert (await sign_in(async_client, user.email)).status_code == 400
    assert (await _code_sign_in(async_client, user.email)).status_code != 200
    code = pyotp.TOTP(secret).now()
    signed_in = await async_client.post(
        f"{AUTH}/email-code/verify",
        json={"email": user.email, "code": CODE, "totp_code": code},
    )
    assert signed_in.status_code == 200, signed_in.text
    assert await _told(db_async, OFF_SUBJECT) == set()


async def test_the_authenticator_stays_at_a_new_address_too(
    async_client: httpx.AsyncClient, db_async: AsyncSession, new_address: str
) -> None:
    """The first code to an address that was never proved clears what an unproved
    sign-up set (``_retire_unverified_password``): not what an administrator kept."""
    user, _ = await _closed(async_client, db_async)
    answer, _ = await _restored(async_client, db_async, user, email=new_address)
    assert answer.status_code == 200, answer.text

    assert (await _code_sign_in(async_client, new_address)).status_code != 200
    await db_async.refresh(user)
    assert user.totp_enabled


async def test_the_authenticator_goes_when_asked_and_the_owner_is_told(
    async_client: httpx.AsyncClient, db_async: AsyncSession, new_address: str
) -> None:
    user, _ = await _closed(async_client, db_async)
    before = user.email

    answer, admin = await _restored(
        async_client,
        db_async,
        user,
        email=new_address,
        remove_authenticator=True,
    )

    assert answer.status_code == 200, answer.text
    assert (user.totp_enabled, user.totp_secret) == (False, None)
    assert (user.mfa_recovery_hashes, user.email) == ([], new_address)
    # Both: the new address was typed by the administrator, the old one may be lost.
    assert await _told(db_async, OFF_SUBJECT) == {before, new_address}
    restored = await mails(db_async, "account-closure-restored:")
    assert {row.payload["to_email"] for row in restored} == {before, new_address}
    rows = await db_async.scalars(
        select(AuditEntry).where(
            AuditEntry.record_type == "account_security",
            AuditEntry.record_id == str(user.id),
        )
    )
    actors = {row.action: row.actor_user_id for row in rows}
    assert actors["totp_disabled"] == admin.id
    assert actors["pw_retired"] == admin.id


@pytest.mark.parametrize("body", [{}, {"is_active": True}, {"first_name": "Ann"}])
async def test_an_open_account_keeps_its_authenticator(
    async_client: httpx.AsyncClient, db_async: AsyncSession, body: dict[str, object]
) -> None:
    user = await make_user(db_async)
    user.totp_secret = totp.encrypt_secret(pyotp.random_base32())
    user.totp_enabled = True
    await db_async.commit()
    answer, _ = await _change(
        async_client, db_async, user, remove_authenticator=True, **body
    )
    assert answer.status_code == 409, answer.text
    assert user.totp_enabled


async def test_a_closed_account_must_be_restored_to_lose_its_authenticator(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user, _ = await _closed(async_client, db_async)
    answer, _ = await _change(async_client, db_async, user, remove_authenticator=True)
    assert answer.status_code == 409, answer.text
    assert user.totp_enabled
    assert (await closure_of(db_async, user)).ended_at is None


@pytest.mark.real_step_up
async def test_the_portal_cannot_ask_for_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user, _ = await _closed(async_client, db_async)
    portal = await make_admin(db_async, app_name="gaa-admin", stepped_up=True)
    answer = await async_client.patch(
        f"{AUTH}/users/{user.id}",
        headers=portal.headers,
        json={"is_active": True, "remove_authenticator": True},
    )
    assert answer.status_code == 403, answer.text
    closure = await closure_of(db_async, user)
    assert closure.ended_at is None
    # A plain restore is open to it.
    plain = await async_client.patch(
        f"{AUTH}/users/{user.id}",
        headers=portal.headers,
        json={"is_active": True, "restore_closure_id": str(closure.id)},
    )
    assert plain.status_code == 200, plain.text


async def test_the_people_screens_say_that_the_owner_closed_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user, _ = await _closed(async_client, db_async)
    switched_off = await make_user(db_async)
    switched_off.is_active = False
    await db_async.commit()
    admin = await make_admin(db_async, superuser=True, stepped_up=True)

    async def _until(user_id: uuid.UUID) -> object:
        one = await async_client.get(f"{AUTH}/users/{user_id}", headers=admin.headers)
        assert one.status_code == 200, one.text
        listed = await async_client.get(
            f"{AUTH}/users?page=1&size=100", headers=admin.headers
        )
        (row,) = [r for r in listed.json()["data"] if r["id"] == str(user_id)]
        for field in ("closed_until", "closure_id"):
            assert row[field] == one.json()[field]
        assert (row["closed_until"] is None) == (row["closure_id"] is None)
        return row["closed_until"]

    assert await _until(user.id) is not None
    assert await _until(switched_off.id) is None
    # A corrected name does not make the account look merely switched off.
    named = await async_client.patch(
        f"{AUTH}/users/{user.id}", headers=admin.headers, json={"first_name": "Ann"}
    )
    assert named.json()["closed_until"] is not None
    on = await async_client.patch(
        f"{AUTH}/users/{user.id}",
        headers=admin.headers,
        json={
            "is_active": True,
            "restore_closure_id": named.json()["closure_id"],
        },
    )
    assert on.json()["closed_until"] is None


async def _still_asked(
    client: httpx.AsyncClient, db: AsyncSession, user: User, secret: str
) -> None:
    """A code sent to the new address is not enough, and the authenticator works."""
    assert (await _code_sign_in(client, user.email)).status_code != 200
    await db.refresh(user)
    assert user.totp_enabled
    signed_in = await client.post(
        f"{AUTH}/email-code/verify",
        json={
            "email": user.email,
            "code": CODE,
            "totp_code": pyotp.TOTP(secret).now(),
        },
    )
    assert signed_in.status_code == 200, signed_in.text


async def test_a_new_address_before_the_owner_restores_keeps_the_authenticator(
    async_client: httpx.AsyncClient, db_async: AsyncSession, new_address: str
) -> None:
    user, _ = await _closed(async_client, db_async)
    changed, _ = await _change(async_client, db_async, user, email=new_address)
    assert changed.status_code == 200, changed.text

    checked = await prove(async_client, new_address)

    assert checked.status_code != 200, checked.text
    await db_async.refresh(user)
    assert user.totp_enabled


async def test_a_new_address_before_the_administrator_restores_keeps_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession, new_address: str
) -> None:
    user, secret = await _closed(async_client, db_async)
    moved, _ = await _change(async_client, db_async, user, email=new_address)
    restored, _ = await _restored(async_client, db_async, user)
    assert (moved.status_code, restored.status_code) == (200, 200)
    await _still_asked(async_client, db_async, user, secret)


async def _cleared_by_the_first_code(
    client: httpx.AsyncClient, db: AsyncSession, user: User
) -> None:
    assert (await _code_sign_in(client, user.email)).status_code == 200
    await db.refresh(user)
    assert not user.totp_enabled


async def test_a_new_address_after_the_restore_is_that_of_an_open_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession, new_address: str
) -> None:
    """There the first code clears it, so that an owner gets in whose authenticator a
    thief set: on an open account nobody else can remove it."""
    user, _ = await _closed(async_client, db_async)
    first = f"first-{new_address}"
    restored, _ = await _restored(async_client, db_async, user, email=first)
    assert restored.status_code == 200, restored.text
    answer, _ = await _change(async_client, db_async, user, email=new_address)
    assert answer.status_code == 200, answer.text
    # Going back to the address of the restore does not bring the protection back.
    for address in (first, new_address):
        await _change(async_client, db_async, user, email=address)
    await _cleared_by_the_first_code(async_client, db_async, user)


async def test_a_new_address_on_an_account_never_closed_works_as_before(
    async_client: httpx.AsyncClient, db_async: AsyncSession, new_address: str
) -> None:
    user = await make_user(db_async)
    user.registration_pending = True
    user.email_verified_at = utc_now()
    user.totp_secret = totp.encrypt_secret(pyotp.random_base32())
    user.totp_enabled = True
    await db_async.commit()
    answer, _ = await _change(async_client, db_async, user, email=new_address)
    assert answer.status_code == 200, answer.text
    await _cleared_by_the_first_code(async_client, db_async, user)


async def test_another_authenticator_is_not_the_one_that_was_kept(
    async_client: httpx.AsyncClient, db_async: AsyncSession, new_address: str
) -> None:
    user, _ = await _closed(async_client, db_async)
    await _restored(async_client, db_async, user, email=new_address)
    user.totp_secret = totp.encrypt_secret(pyotp.random_base32())
    await db_async.commit()
    await _cleared_by_the_first_code(async_client, db_async, user)


async def test_the_first_code_ends_the_protection(
    async_client: httpx.AsyncClient, db_async: AsyncSession, new_address: str
) -> None:
    user, secret = await _closed(async_client, db_async)
    await _restored(async_client, db_async, user, email=new_address)
    assert (await closure_of(db_async, user)).kept_authenticator is not None
    await _still_asked(async_client, db_async, user, secret)
    assert (await closure_of(db_async, user)).kept_authenticator is None


async def test_it_stays_when_its_secret_is_encrypted_again(
    async_client: httpx.AsyncClient, db_async: AsyncSession, new_address: str
) -> None:
    user, secret = await _closed(async_client, db_async)
    await _restored(async_client, db_async, user, email=new_address)
    stored = user.totp_secret
    user.totp_secret = totp.encrypt_secret(secret)
    await db_async.commit()
    assert user.totp_secret != stored
    await _still_asked(async_client, db_async, user, secret)


async def test_the_same_address_in_other_capitals_keeps_its_proof(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user, secret = await _closed(async_client, db_async)
    typed = user.email.upper()
    assert typed != user.email
    answer, _ = await _restored(async_client, db_async, user, email=typed)
    assert answer.status_code == 200, answer.text
    assert user.email_verified_at is not None
    await _still_asked(async_client, db_async, user, secret)


@pytest.mark.usefixtures("deletes_at_once")
async def test_an_open_account_keeps_the_proof_of_an_address_in_other_capitals(
    async_client: httpx.AsyncClient, db_async: AsyncSession, new_address: str
) -> None:
    """Not behind the switch. Another address still has to be proved."""
    user = await make_user(db_async)
    proved = user.email_verified_at
    typed = user.email.upper()
    assert typed != user.email
    answer, _ = await _change(async_client, db_async, user, email=typed)
    assert answer.status_code == 200, answer.text
    assert proved is not None
    assert user.email_verified_at == proved
    await _change(async_client, db_async, user, email=new_address)
    assert user.email_verified_at is None


async def test_a_google_sign_in_that_is_refused_leaves_it_protected(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    new_address: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Somebody else has that Google account: found after the authenticator was right."""
    await seed_permissions_and_roles_async(db_async)
    for name, value in (
        ("GOOGLE_CLIENT_ID", "test-google-client"),
        ("EVENTS_GOOGLE_REDIRECT_URI", "https://events.example.test/cb"),
        ("EVENTS_SSO_CLIENT_SECRET", SecretStr("events-test-client-secret")),
    ):
        monkeypatch.setattr(auth_settings, name, value)
    user, secret = await _closed(async_client, db_async)
    await _restored(async_client, db_async, user, email=new_address)
    token = await modern_service.issue(
        db_async,
        "gl:events",
        user_id=user.id,
        data={"subject": f"google-{user.id}", "email": user.email},
    )
    other = await make_user(db_async)
    db_async.add(
        ExternalIdentity(
            subject=f"google-{user.id}", provider="google", user_id=other.id
        )
    )
    recovery = "abcd-efgh-ijkl"
    user.mfa_recovery_hashes = [recovery_hash(recovery)]
    await db_async.commit()

    refused = await async_client.post(
        f"{AUTH}/apps/events/google/finish",
        json={"challenge": token, "totp_code": recovery},
    )

    assert refused.status_code == 409, refused.text
    await _still_asked(async_client, db_async, user, secret)


async def test_a_mistyped_address_is_corrected_while_it_is_closed(
    async_client: httpx.AsyncClient, db_async: AsyncSession, new_address: str
) -> None:
    user, secret = await _closed(async_client, db_async)
    for address in (f"typo-{new_address}", new_address):
        await _change(async_client, db_async, user, email=address)
    await _restored(async_client, db_async, user)
    await _still_asked(async_client, db_async, user, secret)


async def test_a_refused_code_saves_nothing_else(
    async_client: httpx.AsyncClient, db_async: AsyncSession, new_address: str
) -> None:
    user, _ = await _closed(async_client, db_async)
    await _restored(async_client, db_async, user, email=new_address)
    before = user.hashed_password
    for body in ({}, {"totp_code": "000000"}):
        answer = await _code_sign_in(async_client, new_address, **body)
        assert answer.status_code == 400, answer.text
    await db_async.refresh(user)
    assert user.hashed_password == before
    assert user.email_verified_at is None


async def test_approval_ends_for_an_address_that_was_never_proved_too(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    secret = pyotp.random_base32()
    # As an administrator made it: approved, with an authenticator, address not proved.
    user.registration_pending = False
    user.email_verified_at = None
    user.totp_secret = totp.encrypt_secret(secret)
    user.totp_enabled = True
    await db_async.commit()
    await closures.close(db_async, user_id=user.id, erase_business_contacts=False)
    await db_async.commit()

    restored, _ = await _restored(async_client, db_async, user)

    assert restored.status_code == 200, restored.text
    assert user.registration_pending
    await _still_asked(async_client, db_async, user, secret)


async def test_a_restore_must_name_the_closing(
    async_client: httpx.AsyncClient, db_async: AsyncSession, new_address: str
) -> None:
    user, _ = await _closed(async_client, db_async)
    before = user.email
    answer, _ = await _change(
        async_client, db_async, user, is_active=True, email=new_address
    )
    assert answer.status_code == 409, answer.text
    assert (user.is_active, user.email) == (False, before)


async def test_a_change_of_address_waits_for_a_restore_under_way(
    async_client: httpx.AsyncClient, db_async: AsyncSession, new_address: str
) -> None:
    """Both take the lock of the account, so the proof is read against the address that
    is true then."""
    user, _ = await _closed(async_client, db_async)
    taken: list[uuid.UUID] = []
    real = grants.lock_user

    async def _lock(session: AsyncSession, user_id: uuid.UUID, **more: bool) -> User:
        taken.append(user_id)
        return await real(session, user_id, **more)

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(grants, "lock_user", _lock)
        answer, _ = await _change(async_client, db_async, user, email=new_address)
    assert answer.status_code == 200, answer.text
    assert user.id in taken


async def test_an_authenticator_on_an_address_never_proved_still_goes(
    async_client: httpx.AsyncClient, db_async: AsyncSession, new_address: str
) -> None:
    """A stranger may have signed up with somebody else's address and set it."""
    user = await make_user(db_async)
    user.registration_pending = True
    user.email_verified_at = None
    user.totp_secret = totp.encrypt_secret(pyotp.random_base32())
    user.totp_enabled = True
    await db_async.commit()
    answer, _ = await _change(async_client, db_async, user, email=new_address)
    assert answer.status_code == 200, answer.text
    assert (await _code_sign_in(async_client, new_address)).status_code == 200
    await db_async.refresh(user)
    assert not user.totp_enabled


async def test_a_second_administrator_changes_nothing_after_the_first(
    async_client: httpx.AsyncClient, db_async: AsyncSession, new_address: str
) -> None:
    user, _ = await _closed(async_client, db_async)
    shown = str((await closure_of(db_async, user)).id)
    first, _ = await _change(
        async_client,
        db_async,
        user,
        is_active=True,
        email=new_address,
        restore_closure_id=shown,
    )
    assert first.status_code == 200, first.text

    second, _ = await _change(
        async_client,
        db_async,
        user,
        is_active=True,
        email=f"other-{new_address}",
        restore_closure_id=shown,
    )

    assert second.status_code == 409, second.text
    assert user.email == new_address


async def test_a_form_of_another_closing_restores_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user, _ = await _closed(async_client, db_async)
    for body in ({"is_active": True}, {}):
        answer, _ = await _change(
            async_client,
            db_async,
            user,
            restore_closure_id=str(uuid.uuid4()),
            **body,
        )
        assert answer.status_code == 409, answer.text
    assert (await closure_of(db_async, user)).ended_at is None


async def _kept_at(
    client: httpx.AsyncClient, db: AsyncSession, address: str
) -> tuple[User, str]:
    """An account restored at an address that nobody proved, with the mark open."""
    user, secret = await _closed(client, db)
    answer, _ = await _restored(client, db, user, email=address)
    assert answer.status_code == 200, answer.text
    assert (await closure_of(db, user)).kept_authenticator is not None
    return user, secret


async def test_a_superuser_invitation_asks_for_the_kept_authenticator(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    new_address: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "FRONTEND_HOST", "https://auth.example.test")
    user, secret = await _kept_at(async_client, db_async, new_address)
    key = "a-remembered-device"
    user.known_device_keys = [key]
    await db_async.commit()
    _, headers = await superuser_headers(db_async)
    invited = await invite(async_client, headers, new_address)
    assert invited.status_code == 201, invited.text
    body = {"token": await mailed_token(db_async, new_address), "code": CODE}
    await async_client.post(f"{INVITATIONS}/code", json={"token": body["token"]})

    for wrong in ({}, {"totp_code": "abcd-efgh-ijkl"}):
        refused = await async_client.post(
            f"{INVITATIONS}/accept", json={**body, **wrong}
        )
        assert refused.status_code == 400, refused.text
        await db_async.refresh(user)
        # Nothing was granted, and nothing cleared.
        assert (user.is_superuser, user.totp_enabled) == (False, True)
        assert user.email_verified_at is None
        assert user.known_device_keys == [key]
        assert (await closure_of(db_async, user)).kept_authenticator is not None

    accepted = await async_client.post(
        f"{INVITATIONS}/accept",
        json={**body, "totp_code": pyotp.TOTP(secret).now()},
    )
    assert accepted.status_code == 200, accepted.text
    await db_async.refresh(user)
    assert (user.is_superuser, user.totp_enabled) == (True, True)
    assert user.email_verified_at is not None
    assert key not in user.known_device_keys
    assert (await closure_of(db_async, user)).kept_authenticator is None


async def test_the_password_link_ends_the_protection(
    async_client: httpx.AsyncClient, db_async: AsyncSession, new_address: str
) -> None:
    user, secret = await _kept_at(async_client, db_async, new_address)
    token = await modern_service.issue(
        db_async, "email", user_id=user.id, data={"email": user.email}
    )
    await db_async.commit()
    answer = await async_client.post(
        f"{AUTH}/password/setup/confirm",
        json={"token": token, "new_password": "Verified-password-123!"},
    )
    assert answer.status_code == 200, answer.text
    assert (await closure_of(db_async, user)).kept_authenticator is None
    await _still_asked(async_client, db_async, user, secret)


async def test_the_owners_own_new_address_ends_the_protection(
    db_async: AsyncSession, async_client: httpx.AsyncClient, new_address: str
) -> None:
    user, _ = await _kept_at(async_client, db_async, new_address)
    own = f"own-{new_address}"
    code = await code_for(db_async, user.id, own)
    await service.update_user_me(
        session=db_async,
        current_user=user,
        user_in=UserUpdateMe(email=own, email_code=code),
    )
    assert user.email_verified_at is not None
    assert (await closure_of(db_async, user)).kept_authenticator is None


async def test_the_owners_restore_ends_marks_of_earlier_closings(
    async_client: httpx.AsyncClient, db_async: AsyncSession, new_address: str
) -> None:
    user, secret = await _kept_at(async_client, db_async, new_address)
    earlier = await closure_of(db_async, user)
    db_async.add(
        AccountClosure(
            user_id=user.id,
            closed_at=utc_now(),
            wipe_at=utc_now() + timedelta(days=30),
            erase_business_contacts=False,
            paused={},
        )
    )
    user.is_active = False
    await db_async.commit()

    checked = await prove(async_client, new_address, totp_code=pyotp.TOTP(secret).now())
    assert checked.status_code == 200, checked.text
    restored = await async_client.post(
        f"{CLOSED}/restore", json={"proof": checked.json()["proof"]}
    )

    assert restored.status_code == 200, restored.text
    await db_async.refresh(user)
    await db_async.refresh(earlier)
    assert user.totp_enabled
    assert earlier.kept_authenticator is None


@pytest.mark.real_step_up
async def test_activation_neither_restores_nor_half_opens_a_closed_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user, _ = await _closed(async_client, db_async)
    _, headers = await superuser_headers(db_async)
    admin = await make_admin(db_async, superuser=True, stepped_up=True)
    reason = "The owner asked at the desk"
    onboarding = f"{AUTH}/onboarding/{user.id}"

    for used, path, body in (
        (
            admin.headers,
            "admin-activate",
            {"reason": reason, "expected_email": user.email},
        ),
        (headers, "resend-verification", {"reason": reason}),
        (admin.headers, "activation", {"identity_confirmed": True}),
    ):
        answer = await async_client.post(
            f"{onboarding}/{path}", headers=used, json=body
        )
        assert answer.status_code == 409, f"{path}: {answer.text}"

    await db_async.refresh(user)
    assert not user.is_active
    assert user.registration_pending
    assert (await closure_of(db_async, user)).ended_at is None
