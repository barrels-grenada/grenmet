"""A deleted account closes at once and can be restored for 30 days (#5140)."""

import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pyotp
import pytest
from cryptography.fernet import Fernet
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import app_service, service, totp
from src.auth.closure_models import AccountClosure
from src.auth.config import auth_settings
from src.auth.models import Session, User, UserRoleLink
from src.auth.modern_models import ExternalIdentity
from src.auth.policy import ACCOUNT_APP_ROLE
from src.email_config import email_settings
from src.notifications import dispatch
from src.notifications import service as notifications
from src.notifications.models import OutboundEmail
from src.organisations.models import Membership, MembershipRole, MembershipStatus
from src.subscriptions import newsletter
from src.subscriptions import service as subscriptions
from src.subscriptions.constants import CAP_ALERTS_LIST_KEY, NEWSLETTER_LIST_KEY
from src.subscriptions.models import ListSubscription
from src.utils.datetime import utc_now
from src.utils.email_hash import hash_email
from tests.auth.closure_support import (
    CLOSED,
    CODE,
    ME,
    close,
    closure_of,
    headers_of,
    mails,
    proof_of,
    prove,
    sign_in,
)
from tests.auth.test_step_up import make_admin
from tests.factories import make_role_with_permission, make_user
from tests.organisations.support import make_org


@pytest.fixture(autouse=True)
def _setup(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )
    monkeypatch.setattr(app_service, "new_code", lambda: CODE)


async def _expire(db: AsyncSession, user: User) -> None:
    await db.execute(
        update(AccountClosure)
        .where(AccountClosure.user_id == user.id)
        .values(wipe_at=utc_now() - timedelta(minutes=1))
    )
    await db.commit()


# --- Closing -------------------------------------------------------------------------


async def test_closing_signs_out_everywhere_and_keeps_the_data(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    user_id, email = user.id, user.email
    other_device = await headers_of(async_client, email)

    until = datetime.fromisoformat(await close(async_client, user))

    expected = datetime.now(UTC) + timedelta(days=auth_settings.ACCOUNT_RESTORE_DAYS)
    assert abs(until.replace(tzinfo=UTC) - expected) < timedelta(minutes=1)
    assert (await async_client.get(ME, headers=other_device)).status_code == 401
    db_async.expire_all()
    kept = await db_async.get_one(User, user_id)
    assert (kept.email, kept.first_name) == (email, "Test")
    assert not kept.is_active
    assert not await db_async.scalar(
        select(func.count()).select_from(Session).where(Session.user_id == user_id)
    )


@pytest.mark.usefixtures("deletes_at_once")
async def test_the_switch_off_wipes_at_once_as_before(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    headers = await headers_of(async_client, user.email)
    terms = await async_client.get(f"{ME}/deletion-terms", headers=headers)
    assert terms.json() == {"restore_days": 0}

    answer = await async_client.delete(ME, headers=headers)

    assert answer.json()["restorable_until"] is None
    await db_async.refresh(user)
    assert service.is_anonymised(user)


@pytest.mark.parametrize("promised", [0, 60])
async def test_nothing_is_closed_when_the_page_said_something_else(
    async_client: httpx.AsyncClient, db_async: AsyncSession, promised: int
) -> None:
    """A page from before the switch said "cannot be undone"."""
    user = await make_user(db_async)
    headers = await headers_of(async_client, user.email)
    answer = await async_client.request(
        "DELETE", ME, headers=headers, json={"restore_days": promised}
    )
    assert answer.status_code == 409
    await db_async.refresh(user)
    assert user.is_active


@pytest.mark.usefixtures("deletes_at_once")
async def test_nothing_is_deleted_when_the_promised_days_are_gone(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    headers = await headers_of(async_client, user.email)
    answer = await async_client.request(
        "DELETE", ME, headers=headers, json={"restore_days": 30}
    )
    assert answer.status_code == 409
    await db_async.refresh(user)
    assert user.is_active
    assert not service.is_anonymised(user)


async def test_the_page_is_told_the_days_while_the_switch_is_on(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    headers = await headers_of(async_client, user.email)
    terms = await async_client.get(f"{ME}/deletion-terms", headers=headers)
    assert terms.json() == {"restore_days": 30}


async def test_sign_in_says_closed_only_to_who_knows_the_password(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    until = await close(async_client, user)

    right = await sign_in(async_client, user.email)
    assert right.status_code == 403
    assert right.json()["code"] == "account_closed"
    assert right.json()["restorable_until"][:19] == until[:19]

    wrong = await async_client.post(
        "/api/v1/auth/sessions",
        json={"email": user.email, "password": "not-the-password"},
    )
    nobody = await async_client.post(
        "/api/v1/auth/sessions",
        json={
            "email": f"nobody-{uuid.uuid4()}@example.com",
            "password": "not-the-password",
        },
    )
    assert (wrong.status_code, wrong.json()) == (nobody.status_code, nobody.json())


async def test_the_address_stays_taken_until_the_wipe(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    from src.exceptions import AppException

    user = await make_user(db_async)
    await close(async_client, user)
    with pytest.raises(AppException) as refused:
        await make_user(db_async, email=user.email)
    assert refused.value.status_code in {400, 409}


async def test_the_mail_names_the_date_and_the_way_back(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    await close(async_client, user)
    closure = await closure_of(db_async, user)

    [mail] = await mails(db_async, "account-closure-closed:")

    assert mail.payload["to_email"] == user.email
    text = " ".join(mail.payload["props"]["paragraphs"])
    assert f"{(closure.wipe_at - timedelta(hours=4)):%B %Y}" in text
    assert "Someone else closed it" in text
    assert mail.payload["props"]["primary"]["url"].endswith("/restore")


async def test_work_access_ends_and_the_persons_own_stays(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    person, partner = await make_user(db_async), await make_user(db_async)
    person_id = person.id
    owner = MembershipRole.OWNER
    shared = await make_org(
        db_async, "Shared Ltd", members=((person, owner), (partner, owner))
    )
    own = await make_org(db_async, "Own Ltd", members=((person, owner),))
    given, _ = await make_role_with_permission(db_async, "user.read.all")
    account, _ = await make_role_with_permission(
        db_async, "app.account.access", role_name=ACCOUNT_APP_ROLE
    )
    db_async.add_all(
        [
            UserRoleLink(user_id=person_id, role_id=given.id),
            UserRoleLink(user_id=person_id, role_id=account.id),
        ]
    )
    await db_async.commit()
    account_id, shared_id, own_id = account.id, shared.id, own.id

    await close(async_client, person)
    await _restore(async_client, person.email)

    db_async.expire_all()
    links = await db_async.scalars(
        select(UserRoleLink.role_id).where(UserRoleLink.user_id == person_id)
    )
    assert links.all() == [account_id]
    rows = await db_async.execute(
        select(Membership.organisation_id, Membership.status).where(
            Membership.user_id == person_id
        )
    )
    assert dict(rows.tuples().all()) == {
        shared_id: MembershipStatus.REMOVED.value,
        own_id: MembershipStatus.ACTIVE.value,
    }


async def test_newsletters_pause_and_come_back(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    reader = await _reader(db_async, user.email, NEWSLETTER_LIST_KEY)
    key = f"newsletter:2027-01-20:{reader.id}"
    await close(async_client, user)
    assert not await newsletter.still_wanted(db_async, key)
    await _restore(async_client, user.email)
    assert await newsletter.still_wanted(db_async, key)


async def test_a_weather_warning_still_reaches_a_closed_account(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = await make_user(db_async)
    await _reader(db_async, user.email, CAP_ALERTS_LIST_KEY)
    await close(async_client, user)
    monkeypatch.setattr(
        type(email_settings), "EMAILS_ENABLED", property(lambda _self: True)
    )

    assert await notifications.enqueue_email_once(
        session=db_async,
        to_email=user.email,
        subject="Warning",
        dedupe_key=f"cap-mail:test:{uuid.uuid4()}",
        template="cap-alert",
        props={},
    )
    row = OutboundEmail(to_email=user.email, subject="Warning", transactional=False)
    reason = await dispatch._outbound_skip_reason(db_async, row, None)
    assert reason != "Address is on the suppression list"


async def test_a_sign_up_after_the_closing_works_and_outlives_the_wipe(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    email = user.email
    before = (await _reader(db_async, email, NEWSLETTER_LIST_KEY)).id
    await close(async_client, user)

    await subscriptions.subscribe(
        session=db_async, list_key=CAP_ALERTS_LIST_KEY, email=email
    )
    after = await db_async.scalar(
        select(ListSubscription).where(
            ListSubscription.list_key == CAP_ALERTS_LIST_KEY,
            ListSubscription.email == email,
        )
    )
    assert after is not None
    assert after.last_confirmation_sent_at is not None
    after_id = after.id

    await service.delete_user(session=db_async, user=user)
    db_async.expire_all()
    ended = await db_async.get_one(ListSubscription, before)
    assert (ended.status, ended.email) == ("unsubscribed", None)
    assert (await db_async.get_one(ListSubscription, after_id)).email == email


async def _reader(db: AsyncSession, email: str, list_key: str) -> ListSubscription:
    row = ListSubscription(
        list_key=list_key,
        email=email,
        email_hash=hash_email(email),
        status="confirmed",
        confirmed_at=utc_now(),
    )
    db.add(row)
    await db.commit()
    return row


# --- The proof -----------------------------------------------------------------------


async def _restore(client: httpx.AsyncClient, email: str, **body: object) -> None:
    proof = await proof_of(client, email)
    answer = await client.post(f"{CLOSED}/restore", json={"proof": proof, **body})
    assert answer.status_code == 200, answer.text


async def test_restore_brings_the_account_back_without_a_session(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    user_id = user.id
    await close(async_client, user)

    await _restore(async_client, user.email)

    assert not await db_async.scalar(
        select(func.count()).select_from(Session).where(Session.user_id == user_id)
    )
    assert (await sign_in(async_client, user.email)).status_code == 200
    assert (await closure_of(db_async, user)).outcome == "restored"
    assert len(await mails(db_async, "account-closure-restored:")) == 1


async def test_the_code_request_tells_a_stranger_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    from src.auth.modern_models import AuthChallenge

    closed, open_one = await make_user(db_async), await make_user(db_async)
    await close(async_client, closed)
    replies = [
        await async_client.post(f"{CLOSED}/code", json={"email": email})
        for email in (closed.email, open_one.email, "nobody@example.com")
    ]
    assert {(reply.status_code, reply.text) for reply in replies} == {
        (200, replies[0].text)
    }
    # Only the closed account's code belongs to somebody; the others open nothing.
    users = await db_async.scalars(
        select(AuthChallenge.user_id).where(
            AuthChallenge.purpose == "closed-account-code"
        )
    )
    assert sorted(users.all(), key=str) == sorted([closed.id, None, None], key=str)
    useless = await async_client.post(
        f"{CLOSED}/check", json={"email": open_one.email, "code": CODE}
    )
    assert useless.status_code == 409


async def test_the_authenticator_is_asked_for_and_the_code_survives_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    await close(async_client, user)
    secret = pyotp.random_base32()
    await db_async.execute(
        update(User)
        .where(User.id == user.id)
        .values(totp_secret=totp.encrypt_secret(secret), totp_enabled=True)
    )
    await db_async.commit()

    asked = await prove(async_client, user.email)
    assert asked.status_code == 400
    assert asked.json()["code"] == "second_step_required"
    body = {"email": user.email, "code": CODE}
    wrong = await async_client.post(
        f"{CLOSED}/check", json={**body, "totp_code": "000000"}
    )
    assert wrong.status_code == 400
    assert "proof" not in wrong.json()
    right = await async_client.post(
        f"{CLOSED}/check", json={**body, "totp_code": pyotp.TOTP(secret).now()}
    )
    assert right.status_code == 200, right.text


async def test_a_proof_works_once_and_only_for_its_closure(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    await close(async_client, user)
    proof = await proof_of(async_client, user.email)
    first = await async_client.post(f"{CLOSED}/restore", json={"proof": proof})
    again = await async_client.post(f"{CLOSED}/wipe", json={"proof": proof})
    assert (first.status_code, again.status_code) == (200, 400)
    await db_async.refresh(user)
    assert user.is_active


async def test_a_proof_from_a_mailbox_the_account_left_opens_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    old = user.email
    await close(async_client, user)
    proof = await proof_of(async_client, old)
    await async_client.post(f"{CLOSED}/code", json={"email": old})
    await db_async.execute(
        update(User)
        .where(User.id == user.id)
        .values(email=f"moved-{uuid.uuid4()}@example.com")
    )
    await db_async.commit()

    code = await async_client.post(f"{CLOSED}/check", json={"email": old, "code": CODE})
    wipe = await async_client.post(f"{CLOSED}/wipe", json={"proof": proof})
    restore = await async_client.post(f"{CLOSED}/restore", json={"proof": proof})

    assert (code.status_code, wipe.status_code, restore.status_code) == (409, 409, 409)
    await db_async.refresh(user)
    assert not service.is_anonymised(user)
    assert not user.is_active


async def test_wrong_passwords_of_a_stranger_do_not_stop_the_owner(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def _locked(_email: str) -> bool:
        return True

    user = await make_user(db_async)
    await close(async_client, user)
    secret = pyotp.random_base32()
    await db_async.execute(
        update(User)
        .where(User.id == user.id)
        .values(totp_secret=totp.encrypt_secret(secret), totp_enabled=True)
    )
    await db_async.commit()
    monkeypatch.setattr(app_service.login_lockout, "is_locked", _locked)

    answer = await prove(async_client, user.email, totp_code=pyotp.TOTP(secret).now())

    assert answer.status_code == 200, answer.text


async def test_nothing_is_restored_after_the_final_date(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    await close(async_client, user)
    proof = await proof_of(async_client, user.email)
    await _expire(db_async, user)

    late = await async_client.post(f"{CLOSED}/restore", json={"proof": proof})

    assert late.status_code == 409
    await db_async.refresh(user)
    assert not user.is_active
    assert (await sign_in(async_client, user.email)).status_code == 400


async def test_closed_by_someone_else_removes_every_way_in(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    db_async.add(
        ExternalIdentity(subject="google-1", provider="google", user_id=user.id)
    )
    await db_async.commit()
    await close(async_client, user)

    await _restore(async_client, user.email, closed_by_someone_else=True)

    assert (await sign_in(async_client, user.email)).status_code == 400
    assert await db_async.get(ExternalIdentity, ("google-1", "google")) is None
    await db_async.refresh(user)
    assert user.is_active
    assert user.password_setup_pending


async def test_a_first_proof_of_the_mailbox_removes_the_ways_in_set_before_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    await db_async.execute(
        update(User).where(User.id == user.id).values(email_verified_at=None)
    )
    await db_async.commit()
    await close(async_client, user)

    await _restore(async_client, user.email)

    assert (await sign_in(async_client, user.email)).status_code == 400
    await db_async.refresh(user)
    assert user.email_verified_at is not None


async def test_the_approval_for_staff_apps_ends(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    assert not user.registration_pending
    await close(async_client, user)
    await _restore(async_client, user.email)
    await db_async.refresh(user)
    assert user.registration_pending


async def test_wipe_now_carries_out_the_choice_of_the_delete_page(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.contacts import service as contacts

    erased: list[uuid.UUID] = []

    async def _erase(_session: AsyncSession, user_id: uuid.UUID, **_: object) -> None:
        erased.append(user_id)

    monkeypatch.setattr(contacts, "erase_account_contacts", _erase)
    user = await make_user(db_async)
    user_id = user.id
    await close(async_client, user, erase_business_contacts=True)
    proof = await proof_of(async_client, user.email)

    answer = await async_client.post(f"{CLOSED}/wipe", json={"proof": proof})

    assert answer.status_code == 200, answer.text
    assert erased == [user_id]
    await db_async.refresh(user)
    assert service.is_anonymised(user)
    assert (await closure_of(db_async, user)).outcome == "wiped"


async def test_every_step_is_audited_without_personal_details(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    email = user.email
    await close(async_client, user)
    await _restore(async_client, email)
    rows = (
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.record_type == "account_closure")
        )
    ).all()
    assert {row.action for row in rows} == {"account_closed", "account_restored"}
    assert all(row.actor_user_id == user.id for row in rows)
    assert email not in " ".join(str(row.changes) for row in rows)


# --- An administrator -----------------------------------------------------------------


async def test_an_administrator_restores_but_cannot_switch_off(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async, superuser=True, stepped_up=True)
    user = await make_user(db_async)
    user_id = user.id
    await close(async_client, user)
    await db_async.execute(
        update(User)
        .where(User.id == user_id)
        .values(
            totp_secret=totp.encrypt_secret(pyotp.random_base32()),
            totp_enabled=True,
            mfa_recovery_hashes=["hash"],
        )
    )
    await db_async.commit()

    off = await async_client.patch(
        f"/api/v1/auth/users/{user_id}",
        headers=admin.headers,
        json={"is_active": False},
    )
    assert off.status_code == 409, off.text
    on = await async_client.patch(
        f"/api/v1/auth/users/{user_id}",
        headers=admin.headers,
        json={"is_active": True},
    )
    assert on.status_code == 200, on.text
    # The authenticator may be the thief's, and nobody else could switch it off.
    await db_async.refresh(user)
    assert (user.totp_enabled, user.totp_secret) == (False, None)
    assert user.mfa_recovery_hashes == []
    assert (await closure_of(db_async, user)).outcome == "restored"
    # Whoever closed it may know the password, so the owner starts with a code.
    assert (await sign_in(async_client, user.email)).status_code == 400


async def test_an_administrator_still_deletes_at_once(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.contacts import service as contacts

    erased: list[uuid.UUID] = []

    async def _erase(_session: AsyncSession, user_id: uuid.UUID, **_: object) -> None:
        erased.append(user_id)

    monkeypatch.setattr(contacts, "erase_account_contacts", _erase)
    user = await make_user(db_async)
    await close(async_client, user, erase_business_contacts=True)
    await service.delete_user(session=db_async, user=user)
    await db_async.refresh(user)
    assert service.is_anonymised(user)
    # The owner's choice at the closing still counts.
    assert erased == [user.id]
    assert (await closure_of(db_async, user)).outcome == "wiped"
