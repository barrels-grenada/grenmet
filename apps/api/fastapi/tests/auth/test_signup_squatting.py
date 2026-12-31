"""Pre-registration squatting, the retired password sign-up, and the send limits (#958).

The attack: someone registers a victim's address with their own password. The
fix has two parts, both tested here: the public password sign-up never creates
an account, and the first verified emailed code clears any password that was
set before the mailbox was proven, revokes every session and audits it.
"""

import threading
from datetime import timedelta

import pytest
from fakeredis import FakeAsyncRedis
from sqlalchemy import func, select

from src.audit import service as audit
from src.audit.models import AuditEntry
from src.auth import app_service, modern_service
from src.auth.app_schemas import AccountEmailCodeStart
from src.auth.lockout import LoginLockout, normalised_address
from src.auth.models import User
from src.auth.modern_models import ExternalIdentity
from src.auth.modern_service import drain_setup_emails
from src.auth.passkeys.models import PasskeyCredential
from src.utils.datetime import utc_now
from tests.auth.test_account_lifecycle import make_self_signup_user

BASE = "/api/v1/auth"


def _limit(max_attempts: int, prefix: str) -> LoginLockout:
    return LoginLockout(
        redis_url=None,
        max_attempts=max_attempts,
        lockout_seconds=3600,
        window_seconds=3600,
        client=FakeAsyncRedis(decode_responses=True),
        prefix=prefix,
    )


def _spy_issue(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    issued: list[str] = []
    real = app_service._issue_code

    async def counting(*args, **kwargs):
        issued.append(kwargs.get("target", ""))
        return await real(*args, **kwargs)

    monkeypatch.setattr(app_service, "_issue_code", counting)
    return issued


@pytest.mark.asyncio
async def test_squatted_password_is_cleared_by_the_owners_first_code(
    async_client, db_async, monkeypatch
):
    victim = "victim.squat@example.com"
    attacker_password = "attacker-chosen-password"
    await make_self_signup_user(
        db_async,
        email=victim,
        username="victimsquat",
        password=attacker_password,
        first_name="Victim",
        last_name="Person",
    )
    # Before the owner proves the mailbox, the attacker's password works.
    attacker = await async_client.post(
        f"{BASE}/sessions", json={"email": victim, "password": attacker_password}
    )
    assert attacker.status_code == 200
    attacker_session = attacker.json()["session_token"]

    # The owner signs in with the emailed code.
    monkeypatch.setattr(app_service, "new_code", lambda: "123456")
    monkeypatch.setattr(app_service, "send_email", lambda **_kwargs: None)
    await async_client.post(f"{BASE}/email-code/start", json={"email": victim})
    owner = await async_client.post(
        f"{BASE}/email-code/verify", json={"email": victim, "code": "123456"}
    )
    assert owner.status_code == 200

    # The attacker's password no longer opens the account ...
    retry = await async_client.post(
        f"{BASE}/sessions", json={"email": victim, "password": attacker_password}
    )
    assert retry.status_code != 200
    # ... and the attacker's session is gone.
    exchanged = await async_client.post(
        f"{BASE}/sessions/access-token", json={"session_token": attacker_session}
    )
    assert exchanged.status_code == 401
    # The clearing is audited, without any secret.
    entries = (
        (
            await db_async.execute(
                select(AuditEntry).where(AuditEntry.action == "pw_retired")
            )
        )
        .scalars()
        .all()
    )
    assert entries
    assert all(attacker_password not in str(entry.changes) for entry in entries)


async def _confirm_by_link(client, db, user: User, password: str) -> None:
    token = await modern_service.issue(
        db, "email", user_id=user.id, data={"email": user.email}
    )
    await db.commit()
    answer = await client.post(
        f"{BASE}/password/setup/confirm",
        json={"token": token, "new_password": password},
    )
    assert answer.status_code == 200, answer.text
    await db.refresh(user)


async def _add_ways_in(db, user: User) -> None:
    user.totp_enabled = True
    user.totp_secret = "an-authenticator"
    user.mfa_recovery_hashes = ["hash"]
    user.known_device_keys = ["device"]
    db.add(
        PasskeyCredential(
            user_id=user.id,
            credential_id=user.id.bytes,
            public_key=b"key",
            sign_count=0,
            backup_eligible=False,
            backup_state=False,
            user_handle=user.id.bytes,
            nickname="Key",
        )
    )
    db.add(ExternalIdentity(subject=f"g-{user.id}", provider="google", user_id=user.id))
    await db.commit()


async def _links(db, user: User) -> tuple[int, int]:
    counts = [
        await db.scalar(select(func.count()).where(model.user_id == user.id))
        for model in (PasskeyCredential, ExternalIdentity)
    ]
    return counts[0], counts[1]


@pytest.mark.asyncio
async def test_the_password_link_sets_an_account_up_like_the_first_code(
    async_client, db_async
):
    user_id = await make_self_signup_user(
        db_async,
        email="link.first@example.com",
        username="linkfirst",
        password="the-first-password",
        first_name="Link",
        last_name="Owner",
    )
    user = await db_async.get(User, user_id)
    await _add_ways_in(db_async, user)

    await _confirm_by_link(async_client, db_async, user, "The-owners-password-1!")

    assert (user.totp_enabled, user.totp_secret) == (False, None)
    assert (user.mfa_recovery_hashes, user.known_device_keys) == ([], [])
    assert await _links(db_async, user) == (0, 0)
    assert user.email_verified_at is not None
    assert user.password_setup_pending is False
    owner = await async_client.post(
        f"{BASE}/sessions",
        json={"email": user.email, "password": "The-owners-password-1!"},
    )
    assert owner.status_code == 200, owner.text


@pytest.mark.asyncio
@pytest.mark.parametrize("why", ["approved", "proved before", "activated"])
async def test_the_password_link_leaves_what_a_code_leaves(async_client, db_async, why):
    """Staff and administrators are approved; a proved owner set these themselves."""
    user_id = await make_self_signup_user(
        db_async,
        email=f"{why.replace(' ', '.')}@example.com",
        username=why.replace(" ", ""),
        password="their-own-password",
        first_name="Link",
        last_name="Holder",
    )
    user = await db_async.get(User, user_id)
    if why == "approved":
        user.registration_pending = False
    elif why == "proved before":
        user.email_verified_at = utc_now()
    else:
        user.email_verification_required = False
        await audit.record_change(
            db_async,
            entity_type="account",
            entity_id=str(user.id),
            record_type="account_activation",
            record_id=str(user.id),
            action="activated",
            changes={},
        )
    await _add_ways_in(db_async, user)

    await _confirm_by_link(async_client, db_async, user, "Their-new-password-1!")

    assert user.totp_enabled
    assert user.mfa_recovery_hashes == ["hash"]
    assert await _links(db_async, user) == (1, 1)


def test_mailbox_keys_fold_aliases_and_keep_other_domains() -> None:
    assert normalised_address("Jane.Doe+news@Gmail.com") == "janedoe@gmail.com"
    assert normalised_address("jane@googlemail.com") == "jane@gmail.com"
    assert normalised_address("a.b+x@example.com") == "a.b@example.com"


@pytest.mark.asyncio
async def test_aliases_share_one_send_cap(async_client, db_async, monkeypatch):
    _ = db_async
    monkeypatch.setattr(app_service, "email_code_send_limit", _limit(2, "codesend"))
    monkeypatch.setattr(app_service, "send_email", lambda **_kwargs: None)
    issued = _spy_issue(monkeypatch)
    for address in ("a.b+1@gmail.com", "ab@gmail.com", "a.b+2@googlemail.com"):
        response = await async_client.post(
            f"{BASE}/email-code/start", json={"email": address}
        )
        assert response.status_code == 200
    assert len(issued) == 2


@pytest.mark.asyncio
async def test_cooldown_ignores_a_second_request_for_the_same_mailbox(
    async_client, db_async, monkeypatch
):
    _ = db_async
    monkeypatch.setattr(app_service, "email_code_cooldown", _limit(1, "codecool"))
    monkeypatch.setattr(app_service, "send_email", lambda **_kwargs: None)
    issued = _spy_issue(monkeypatch)
    first = await async_client.post(
        f"{BASE}/email-code/start", json={"email": "cool@example.com"}
    )
    second = await async_client.post(
        f"{BASE}/email-code/start", json={"email": "cool@example.com"}
    )
    assert first.json() == second.json()
    assert len(issued) == 1


@pytest.mark.asyncio
async def test_per_address_ip_cap_stops_a_burst_from_one_client(db_async, monkeypatch):
    monkeypatch.setattr(app_service, "email_code_ip_limit", _limit(2, "codeip"))
    monkeypatch.setattr(app_service, "send_email", lambda **_kwargs: None)
    issued = _spy_issue(monkeypatch)
    for index in range(4):
        await app_service.account_email_code_start(
            session=db_async,
            body=AccountEmailCodeStart(email=f"burst{index}@example.com"),
            client_ip="203.0.113.9",
        )
    assert len(issued) == 2


@pytest.mark.asyncio
async def test_password_setup_reply_is_the_same_known_unknown_and_failed(
    async_client, db_async, monkeypatch
):
    _ = db_async
    known = await make_self_signup_user(
        db_async,
        email="known.setup@example.com",
        username="knownsetup",
        password="password-for-known",
        first_name="K",
        last_name="S",
    )
    _ = known
    monkeypatch.setattr(
        modern_service,
        "send_email",
        lambda **_kwargs: (_ for _ in ()).throw(RuntimeError("smtp down")),
    )
    replies = []
    for address in ("known.setup@example.com", "nobody.setup@example.com"):
        response = await async_client.post(
            f"{BASE}/password/setup", json={"email": address}
        )
        assert response.status_code == 200
        replies.append(response.json())
    await drain_setup_emails()
    assert replies[0] == replies[1]


@pytest.mark.asyncio
async def test_password_setup_reply_does_not_wait_for_the_mail_provider(
    async_client, db_async, monkeypatch
):
    await make_self_signup_user(
        db_async,
        email="slow.setup@example.com",
        username="slowsetup",
        password="password-for-slow",
        first_name="S",
        last_name="L",
    )
    let_go = threading.Event()
    answered: list[bool] = []

    def held_provider(**_kwargs: object) -> None:
        # The limit only ends a reply that does wait: the test then fails, not hangs.
        answered.append(let_go.wait(30))

    monkeypatch.setattr(modern_service, "send_email", held_provider)
    try:
        response = await async_client.post(
            f"{BASE}/password/setup", json={"email": "slow.setup@example.com"}
        )
        assert response.status_code == 200
        assert answered == [], "the reply waited on the mail provider"
    finally:
        let_go.set()
    await drain_setup_emails()
    assert answered == [True]


@pytest.mark.asyncio
async def test_password_setup_is_capped_per_address(
    async_client, db_async, monkeypatch
):
    await make_self_signup_user(
        db_async,
        email="capped.setup@example.com",
        username="cappedsetup",
        password="password-for-capped",
        first_name="C",
        last_name="S",
    )
    monkeypatch.setattr(
        modern_service, "password_setup_send_limit", _limit(2, "setupsend")
    )
    sent: list[str] = []
    monkeypatch.setattr(
        modern_service, "send_email", lambda **kwargs: sent.append(kwargs["email_to"])
    )
    for _ in range(4):
        response = await async_client.post(
            f"{BASE}/password/setup", json={"email": "capped.setup@example.com"}
        )
        assert response.status_code == 200
    await drain_setup_emails()
    assert len(sent) == 2


@pytest.mark.asyncio
async def test_squatter_authenticator_and_links_are_cleared_before_the_owner_signs_in(
    async_client, db_async, monkeypatch
):
    """F2: a squatter's authenticator must not block the owner's code sign-in."""
    from sqlalchemy import select as sa_select

    from src.auth.models import User
    from src.auth.modern_models import ExternalIdentity

    victim = "victim.totp@example.com"
    squatter = await make_self_signup_user(
        db_async,
        email=victim,
        username="victimtotp",
        password="squatter-password-here",
        first_name="V",
        last_name="T",
    )
    user = (
        await db_async.execute(sa_select(User).where(User.id == squatter))
    ).scalar_one()
    user.totp_enabled = True
    user.totp_secret = "JBSWY3DPEHPK3PXP"
    user.mfa_recovery_hashes = ["deadbeef"]
    user.known_device_keys = ["Chrome on Linux"]
    db_async.add(
        ExternalIdentity(subject="google-sub-1", provider="google", user_id=squatter)
    )
    await db_async.commit()

    monkeypatch.setattr(app_service, "new_code", lambda: "123456")
    monkeypatch.setattr(app_service, "send_email", lambda **_kwargs: None)
    await async_client.post(f"{BASE}/email-code/start", json={"email": victim})
    owner = await async_client.post(
        f"{BASE}/email-code/verify", json={"email": victim, "code": "123456"}
    )
    # Without the retirement first, the squatter's TOTP would demand a code here.
    assert owner.status_code == 200, owner.text

    await db_async.refresh(user)
    assert user.totp_enabled is False
    assert user.totp_secret is None
    assert user.mfa_recovery_hashes == []
    assert user.known_device_keys == []
    links = (
        (
            await db_async.execute(
                sa_select(ExternalIdentity).where(ExternalIdentity.user_id == squatter)
            )
        )
        .scalars()
        .all()
    )
    assert links == []


@pytest.mark.asyncio
async def test_administrator_created_password_survives_the_owners_code(
    async_client, db_async, monkeypatch
):
    """F8: accounts an administrator created with a password are not retired."""
    from src.auth.schemas import UserCreate
    from src.auth.service import create_user

    admin_made = "admin.made@example.com"
    await create_user(
        session=db_async,
        user_create=UserCreate(
            email=admin_made,
            username="madeby.ada",
            password="admin-set-password-1",
            first_name="Admin",
            last_name="Made",
        ),
    )
    monkeypatch.setattr(app_service, "new_code", lambda: "123456")
    monkeypatch.setattr(app_service, "send_email", lambda **_kwargs: None)
    await async_client.post(f"{BASE}/email-code/start", json={"email": admin_made})
    await async_client.post(
        f"{BASE}/email-code/verify", json={"email": admin_made, "code": "123456"}
    )
    still = await async_client.post(
        f"{BASE}/sessions",
        json={"email": admin_made, "password": "admin-set-password-1"},
    )
    assert still.status_code == 200


@pytest.mark.asyncio
async def test_setup_link_cap_tells_an_administrator_instead_of_succeeding(
    db_async, monkeypatch
):
    """F4: a capped resend raises 429 for the admin; the public route stays silent."""
    from starlette.requests import Request

    from src.auth import modern_service
    from src.auth.lockout import LoginLockout
    from src.auth.modern_schemas import EmailRequest
    from src.exceptions import AppException

    monkeypatch.setattr(
        modern_service,
        "password_setup_send_limit",
        LoginLockout(
            redis_url=None,
            max_attempts=0,
            lockout_seconds=1,
            window_seconds=1,
            client=FakeAsyncRedis(decode_responses=True),
        ),
    )
    request = Request(
        {
            "type": "http",
            "headers": [],
            "client": ("127.0.0.1", 1),
            "server": ("t", 80),
            "path": "/x",
        }
    )
    with pytest.raises(AppException) as raised:
        await modern_service.email_request(
            request,
            db_async,
            EmailRequest(email="cap@example.com"),
            await_delivery=True,
        )
    assert raised.value.status_code == 429


@pytest.mark.asyncio
async def test_delivery_failure_log_names_the_error_not_the_address(
    async_client, db_async, monkeypatch
):
    """F6: the log carries the exception class only, never the recipient."""
    await make_self_signup_user(
        db_async,
        email="leak.check@example.com",
        username="leakcheck",
        password="password-for-leak-check",
        first_name="L",
        last_name="C",
    )

    def boom(**kwargs):
        raise ValueError(f"provider rejected {kwargs['email_to']}")

    monkeypatch.setattr(modern_service, "send_email", boom)
    from unittest.mock import MagicMock

    log = MagicMock()
    monkeypatch.setattr(modern_service, "logger", log)
    await async_client.post(
        f"{BASE}/password/setup", json={"email": "leak.check@example.com"}
    )
    await modern_service.drain_setup_emails()
    logged = repr(log.warning.call_args_list)
    assert log.warning.called
    assert "leak.check@example.com" not in logged
    assert "ValueError" in logged


# --- Google sign-in retires an unproven registration (#2513) ------------------

_PATHS = (
    ("/api/v1/auth/google/finish", "google-login"),
    (f"{BASE}/apps/events/google/finish", "gl:events"),
)


async def _seed_squatter(db_async, *, email, username, totp=True):
    from src.auth.models import Session as LoginSession
    from src.auth.models import User
    from src.auth.modern_models import ExternalIdentity
    from src.organisations.models import ApiKey
    from src.utils.datetime import utc_now
    from tests.factories import make_user
    from tests.organisations.support import make_org

    user_id = await make_self_signup_user(
        db_async,
        email=email,
        username=username,
        password="squatter-password-here",
        first_name="S",
        last_name="Q",
    )
    user = await db_async.get(User, user_id)
    if totp:
        user.totp_enabled = True
        user.totp_secret = "JBSWY3DPEHPK3PXP"
        user.mfa_recovery_hashes = ["deadbeef"]
    user.known_device_keys = ["Chrome on Linux"]
    db_async.add(
        ExternalIdentity(
            subject=f"squatter-sub-{username}", provider="google", user_id=user_id
        )
    )
    db_async.add(
        LoginSession(
            user_id=user_id,
            session_token=f"squatter-token-{username}",
            expires_at=utc_now() + timedelta(days=1),
        )
    )
    owner = await make_user(db_async)
    org = await make_org(db_async, f"Squat {username}", members=(), apps=())
    _ = owner
    db_async.add(
        ApiKey(
            id=f"key-{username}",
            organisation_id=org.id,
            name="squatter key",
            key_prefix="sqk",
            key_hash=f"hash-{username}",
            scopes=[],
            created_by_user_id=user_id,
        )
    )
    await db_async.commit()
    return user_id


async def _google_finish(
    async_client, db_async, monkeypatch, path, purpose, user_id, email
):
    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db_async)
    monkeypatch.setattr(modern_service.auth_settings, "GOOGLE_CLIENT_ID", "x.apps")
    monkeypatch.setattr(
        modern_service.auth_settings, "EVENTS_GOOGLE_REDIRECT_URI", "https://e/cb"
    )
    token = await modern_service.issue(
        db_async,
        purpose,
        user_id=user_id,
        data={"subject": "victim-google-sub", "email": email},
    )
    await db_async.commit()
    return await async_client.post(path, json={"challenge": token, "totp_code": ""})


@pytest.mark.parametrize(("path", "purpose"), _PATHS)
@pytest.mark.asyncio
async def test_google_finish_retires_everything_a_squatter_held(
    async_client, db_async, monkeypatch, path, purpose
):
    from src.auth.models import Session as LoginSession
    from src.auth.models import User
    from src.auth.modern_models import ExternalIdentity
    from src.auth.utils import verify_password
    from src.organisations.models import ApiKey

    email = f"victim.google.{purpose.replace(':', '')}@example.com"
    username = f"vg{purpose.replace(':', '').replace('-', '')}"
    user_id = await _seed_squatter(db_async, email=email, username=username)
    # The squatter's authenticator must not block the owner (ordering).
    response = await _google_finish(
        async_client, db_async, monkeypatch, path, purpose, user_id, email
    )
    assert response.status_code == 200, response.text
    db_async.expire_all()
    user = await db_async.get(User, user_id)
    assert user.email_verified_at is not None
    assert user.totp_enabled is False
    assert user.totp_secret is None
    assert user.mfa_recovery_hashes == []
    assert user.known_device_keys == []
    assert user.password_setup_pending is True
    assert not verify_password("squatter-password-here", user.hashed_password)
    old = (
        (
            await db_async.execute(
                select(LoginSession).where(
                    LoginSession.session_token == f"squatter-token-{username}"
                )
            )
        )
        .scalars()
        .all()
    )
    assert old == []
    subjects = (
        (
            await db_async.execute(
                select(ExternalIdentity.subject).where(
                    ExternalIdentity.user_id == user_id
                )
            )
        )
        .scalars()
        .all()
    )
    assert subjects == ["victim-google-sub"]
    key = await db_async.get(ApiKey, f"key-{username}")
    assert key.revoked_at is not None


@pytest.mark.parametrize(("path", "purpose"), _PATHS)
@pytest.mark.asyncio
async def test_google_finish_does_not_retire_an_admin_activated_account(
    async_client, db_async, monkeypatch, path, purpose
):
    from src.auth.models import Session as LoginSession
    from src.auth.models import User
    from src.auth.utils import verify_password

    email = f"activated.google.{purpose.replace(':', '')}@example.com"
    username = f"ag{purpose.replace(':', '').replace('-', '')}"
    user_id = await _seed_squatter(db_async, email=email, username=username, totp=False)
    user = await db_async.get(User, user_id)
    user.email_verification_required = False
    db_async.add(
        AuditEntry(
            entity_type="account",
            entity_id=str(user_id),
            record_type="account_activation",
            record_id=str(user_id),
            action="activated",
            changes=[],
        )
    )
    await db_async.commit()
    response = await _google_finish(
        async_client, db_async, monkeypatch, path, purpose, user_id, email
    )
    assert response.status_code == 200, response.text
    db_async.expire_all()
    user = await db_async.get(User, user_id)
    assert verify_password("squatter-password-here", user.hashed_password)
    kept = (
        (
            await db_async.execute(
                select(LoginSession).where(
                    LoginSession.session_token == f"squatter-token-{username}"
                )
            )
        )
        .scalars()
        .all()
    )
    assert len(kept) == 1


@pytest.mark.parametrize(("path", "purpose"), _PATHS)
@pytest.mark.asyncio
async def test_google_finish_refuses_an_identity_linked_to_another_user(
    async_client, db_async, monkeypatch, path, purpose
):
    from src.auth.modern_models import ExternalIdentity
    from tests.factories import make_user

    other = await make_user(db_async)
    db_async.add(
        ExternalIdentity(
            subject="victim-google-sub", provider="google", user_id=other.id
        )
    )
    email = f"conflict.{purpose.replace(':', '')}@example.com"
    user_id = await make_self_signup_user(
        db_async,
        email=email,
        username=f"cf{purpose.replace(':', '').replace('-', '')}",
        password="some-password-here-1",
        first_name="C",
        last_name="F",
    )
    await db_async.commit()
    response = await _google_finish(
        async_client, db_async, monkeypatch, path, purpose, user_id, email
    )
    assert response.status_code == 409
