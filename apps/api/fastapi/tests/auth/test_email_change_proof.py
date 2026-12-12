"""Issues #1535, #3083: a new email address is proven before it is used.

A stolen or unattended session must not be able to move the account to another
address and then take it over through password recovery. The new address is held back
(the old one stays the sign-in and reset identity) until the code mailed to it is sent
back with the change. The old address is told when the change completes, through the
notifications outbox. Freshness ("Confirm it's you") is tested in
``test_confirm_before_sensitive_changes.py``.
"""

from datetime import timedelta

import pytest
from sqlalchemy import select

from src.auth import app_service, service
from src.auth import email_change as email_change_module
from src.auth.models import User
from src.auth.schemas import UserUpdateMe
from src.exceptions import AppException
from src.notifications.models import OutboundEmail
from src.outbox import Outbox
from src.rate_limit import limiter
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.utils.utils import random_email

ME = "/api/v1/auth/users/me"
START_CODE = "/api/v1/auth/users/me/email-change/code"
PROOF_DETAIL = "email_change_proof_required"


async def _headers(db, user) -> dict[str, str]:
    """A signed-in session for ``user`` without going through the password form."""
    db_session, _ = await service.create_session(
        session=db,
        user=user,
        client_type="web",
        app_name="auth",
        enforce_approval=False,
    )
    token, _ = service.issue_access_token_for_user(
        user=user,
        expires_delta=service.get_session_access_token_expires_delta(),
        db_session=db_session,
    )
    return {"Authorization": f"Bearer {token}"}


def _capture_code_emails(monkeypatch) -> list[tuple[str, str]]:
    sent: list[tuple[str, str]] = []

    def capture(*, email: str, code: str, **_options: str) -> None:
        sent.append((email, code))

    monkeypatch.setattr(app_service, "_schedule_code_email", capture)
    return sent


async def _notices_to(db, address: str) -> list[OutboundEmail]:
    return list(
        (
            await db.scalars(
                select(OutboundEmail).where(OutboundEmail.to_email == address)
            )
        ).all()
    )


async def _change(async_client, headers, sent, new_email):
    """Ask for the code, then send it back with the change."""
    asked = await async_client.post(
        START_CODE, json={"email": new_email}, headers=headers
    )
    assert asked.status_code == 200, asked.text
    _, code = sent[-1]
    return await async_client.patch(
        ME, json={"email": new_email, "email_code": code}, headers=headers
    )


async def test_the_code_goes_to_the_new_address_and_it_then_changes(
    async_client, db_async, monkeypatch
):
    user = await make_user(db_async)
    headers = await _headers(db_async, user)
    sent = _capture_code_emails(monkeypatch)
    new_email = random_email()

    response = await _change(async_client, headers, sent, new_email)

    assert response.status_code == 200, response.text
    assert sent[0][0] == new_email
    await db_async.refresh(user)
    assert user.email == new_email
    # The code proved the mailbox.
    assert user.email_verified_at is not None


async def test_an_unproven_address_is_never_used_to_sign_in_or_reset(
    async_client, db_async, monkeypatch
):
    user = await make_user(db_async)
    old_email = user.email
    headers = await _headers(db_async, user)
    sent = _capture_code_emails(monkeypatch)
    new_email = random_email()

    asked = await async_client.post(
        START_CODE, json={"email": new_email}, headers=headers
    )
    assert asked.status_code == 200
    await db_async.refresh(user)
    assert user.email == old_email

    # The code mailed to the new address does not sign anyone in there.
    _, code = sent[0]
    sign_in = await async_client.post(
        "/api/v1/auth/email-code/verify", json={"email": new_email, "code": code}
    )
    assert sign_in.status_code == 400
    # The new address is not an account yet: a reset for it finds nothing.
    assert (
        await db_async.scalar(select(User.id).where(User.email == new_email))
    ) is None
    # The change itself without the code is refused and changes nothing.
    refused = await async_client.patch(ME, json={"email": new_email}, headers=headers)
    assert refused.status_code == 400
    assert PROOF_DETAIL in refused.json()["detail"]
    await db_async.refresh(user)
    assert user.email == old_email


async def test_a_wrong_code_is_refused_and_changes_nothing(
    async_client, db_async, monkeypatch
):
    user = await make_user(db_async)
    old_email = user.email
    headers = await _headers(db_async, user)
    sent = _capture_code_emails(monkeypatch)
    new_email = random_email()
    await async_client.post(START_CODE, json={"email": new_email}, headers=headers)
    wrong = "000000" if sent[0][1] != "000000" else "111111"

    response = await async_client.patch(
        ME, json={"email": new_email, "email_code": wrong}, headers=headers
    )

    assert response.status_code == 400
    await db_async.refresh(user)
    assert user.email == old_email


async def test_the_code_only_works_for_the_address_it_was_sent_to(
    async_client, db_async, monkeypatch
):
    user = await make_user(db_async)
    headers = await _headers(db_async, user)
    sent = _capture_code_emails(monkeypatch)
    await async_client.post(START_CODE, json={"email": random_email()}, headers=headers)

    response = await async_client.patch(
        ME,
        json={"email": random_email(), "email_code": sent[0][1]},
        headers=headers,
    )

    assert response.status_code == 400


async def test_another_accounts_code_is_not_this_accounts_proof(
    async_client, db_async, monkeypatch
):
    user = await make_user(db_async)
    other = await make_user(db_async)
    sent = _capture_code_emails(monkeypatch)
    new_email = random_email()
    other_headers = await _headers(db_async, other)
    await async_client.post(
        START_CODE, json={"email": new_email}, headers=other_headers
    )

    response = await async_client.patch(
        ME,
        json={"email": new_email, "email_code": sent[0][1]},
        headers=await _headers(db_async, user),
    )

    assert response.status_code == 400


async def test_the_code_is_single_use(async_client, db_async, monkeypatch):
    user = await make_user(db_async)
    headers = await _headers(db_async, user)
    sent = _capture_code_emails(monkeypatch)
    new_email = random_email()
    assert (await _change(async_client, headers, sent, new_email)).status_code == 200

    again = await async_client.patch(
        ME,
        json={"email": random_email(), "email_code": sent[0][1]},
        headers=headers,
    )

    assert again.status_code == 400


async def test_an_expired_code_is_refused(async_client, db_async, monkeypatch):
    user = await make_user(db_async)
    old_email = user.email
    headers = await _headers(db_async, user)
    sent = _capture_code_emails(monkeypatch)
    new_email = random_email()
    await async_client.post(START_CODE, json={"email": new_email}, headers=headers)
    monkeypatch.setattr(
        app_service, "utc_now", lambda: utc_now() + timedelta(minutes=30)
    )

    response = await async_client.patch(
        ME, json={"email": new_email, "email_code": sent[0][1]}, headers=headers
    )

    assert response.status_code == 400
    await db_async.refresh(user)
    assert user.email == old_email


async def test_a_taken_address_gets_the_same_reply_and_no_code(
    async_client, db_async, monkeypatch
):
    user = await make_user(db_async)
    taken = await make_user(db_async)
    headers = await _headers(db_async, user)
    sent = _capture_code_emails(monkeypatch)

    response = await async_client.post(
        START_CODE, json={"email": taken.email}, headers=headers
    )

    assert response.status_code == 200
    assert sent == []


async def test_attempts_are_limited_per_account(async_client, db_async, monkeypatch):
    """Sends and changes share one limit, so the 409 for a taken address cannot be
    asked without limit."""
    user = await make_user(db_async)
    headers = await _headers(db_async, user)
    _capture_code_emails(monkeypatch)
    monkeypatch.setattr(limiter, "enabled", True)
    monkeypatch.setattr(email_change_module, "ATTEMPT_LIMIT", "2/minute")

    statuses = []
    for _ in range(3):
        response = await async_client.patch(
            ME,
            json={"email": random_email(), "email_code": "000000"},
            headers=headers,
        )
        statuses.append(response.status_code)

    assert statuses == [400, 400, 429]
    send = await async_client.post(
        START_CODE, json={"email": random_email()}, headers=headers
    )
    assert send.status_code == 429


async def test_name_only_update_needs_no_proof(async_client, db_async):
    user = await make_user(db_async)
    headers = await _headers(db_async, user)

    response = await async_client.patch(
        ME, json={"first_name": "Ada", "last_name": "Lovelace"}, headers=headers
    )

    assert response.status_code == 200
    assert response.json()["first_name"] == "Ada"


async def test_same_email_needs_no_proof(async_client, db_async):
    user = await make_user(db_async)
    headers = await _headers(db_async, user)

    response = await async_client.patch(
        ME, json={"email": user.email, "first_name": "Ada"}, headers=headers
    )

    assert response.status_code == 200


async def test_old_address_is_told_when_the_change_completes(
    async_client, db_async, monkeypatch
):
    user = await make_user(db_async)
    old_email = user.email
    headers = await _headers(db_async, user)
    sent = _capture_code_emails(monkeypatch)
    new_email = random_email()
    await async_client.post(START_CODE, json={"email": new_email}, headers=headers)
    # Asking for the code tells nobody yet.
    assert await _notices_to(db_async, old_email) == []

    response = await async_client.patch(
        ME, json={"email": new_email, "email_code": sent[0][1]}, headers=headers
    )

    assert response.status_code == 200
    notices = await _notices_to(db_async, old_email)
    assert len(notices) == 1
    notice = notices[0]
    assert notice.template == "notification"
    assert notice.transactional is True
    assert notice.subject == "Your email address was changed"
    queued = await db_async.scalar(
        select(Outbox).where(
            Outbox.topic == "email.deliver", Outbox.dedupe_key == str(notice.id)
        )
    )
    assert queued is not None


async def test_name_change_tells_nobody(async_client, db_async):
    user = await make_user(db_async)
    old_email = user.email
    headers = await _headers(db_async, user)

    await async_client.patch(ME, json={"first_name": "Ada"}, headers=headers)

    assert await _notices_to(db_async, old_email) == []


async def test_a_cooling_mailbox_gets_the_same_reply_and_no_second_mail(
    async_client, db_async, monkeypatch
):
    """The cooldown must not tell whether a code was just sent to a mailbox."""
    user = await make_user(db_async)
    headers = await _headers(db_async, user)
    sent = _capture_code_emails(monkeypatch)
    # The real cooldown is Redis-backed; CI has no Redis, so use a stand-in.
    monkeypatch.setattr(email_change_module, "email_code_cooldown", _OncePerKey())
    new_email = random_email()

    first = await async_client.post(
        START_CODE, json={"email": new_email}, headers=headers
    )
    second = await async_client.post(
        START_CODE, json={"email": new_email}, headers=headers
    )

    assert first.status_code == second.status_code == 200
    assert first.json() == second.json()
    assert len(sent) == 1


async def test_a_completed_change_expires_the_other_pending_codes(
    async_client, db_async, monkeypatch
):
    user = await make_user(db_async)
    headers = await _headers(db_async, user)
    sent = _capture_code_emails(monkeypatch)
    other_address = random_email()
    await async_client.post(START_CODE, json={"email": other_address}, headers=headers)
    other_code = sent[0][1]
    assert (
        await _change(async_client, headers, sent, random_email())
    ).status_code == 200

    stale = await async_client.patch(
        ME, json={"email": other_address, "email_code": other_code}, headers=headers
    )

    assert stale.status_code == 400


async def test_email_change_code_cannot_sign_in(async_client, db_async, monkeypatch):
    user = await make_user(db_async)
    headers = await _headers(db_async, user)
    sent = _capture_code_emails(monkeypatch)
    await async_client.post(START_CODE, json={"email": random_email()}, headers=headers)
    email, code = sent[0]

    response = await async_client.post(
        "/api/v1/auth/email-code/verify", json={"email": email, "code": code}
    )

    assert response.status_code == 400


async def test_the_service_refuses_a_changed_email_with_no_code(db_async):
    user = await make_user(db_async)
    with pytest.raises(AppException) as refused:
        await service.update_user_me(
            session=db_async,
            current_user=user,
            user_in=UserUpdateMe(email=random_email()),
        )
    assert PROOF_DETAIL in str(refused.value)


class _OncePerKey:
    """Cooldown stand-in: each key is allowed once."""

    def __init__(self) -> None:
        self.seen: set[str] = set()

    async def allow(self, key: str) -> bool:
        if key in self.seen:
            return False
        self.seen.add(key)
        return True
