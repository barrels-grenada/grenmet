"""Google and app-handoff sign-ins are audited (#3139).

One ``account_security`` row per outcome: ``google_sign_in`` / ``handoff_sign_in`` on
success (with the session id and app), ``sign_in_failed`` on a refusal for a real
account. No row holds a secret, code or the address, and a refusal for no account
writes nothing.
"""

import json

import pytest
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.audit.models import AuditEntry
from src.auth import app_service, modern_service, service
from src.auth.config import auth_settings
from src.auth.models import User
from tests.auth.test_app_handoff import (
    CLIENT_SECRET,
    _account_session,
    _redeem,
    _start,
    _state,
)
from tests.factories import make_user

ACCOUNT_FINISH = "/api/v1/auth/google/finish"
EVENTS_FINISH = "/api/v1/auth/apps/events/google/finish"


@pytest.fixture(autouse=True)
async def configured(monkeypatch, db_async):
    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db_async)
    monkeypatch.setattr(auth_settings, "GOOGLE_CLIENT_ID", "test-google-client")
    monkeypatch.setattr(
        auth_settings, "EVENTS_GOOGLE_REDIRECT_URI", "https://events.example.test/cb"
    )
    monkeypatch.setattr(
        auth_settings, "EVENTS_SSO_CLIENT_SECRET", SecretStr(CLIENT_SECRET)
    )
    monkeypatch.setattr(app_service, "send_email", lambda **_: None)


async def rows(db: AsyncSession, user: User, action: str | None = None):
    query = select(AuditEntry).where(
        AuditEntry.record_type == "account_security",
        AuditEntry.record_id == str(user.id),
    )
    if action is not None:
        query = query.where(AuditEntry.action == action)
    return list((await db.execute(query.order_by(AuditEntry.created_at))).scalars())


def fields(entry: AuditEntry) -> dict[str, str]:
    return {change["field"]: change["new"] for change in entry.changes}


async def challenge(
    db: AsyncSession, user: User, purpose: str, email: str | None = None
):
    token = await modern_service.issue(
        db,
        purpose,
        user_id=user.id,
        data={"subject": f"google-{user.id}", "email": email or user.email},
    )
    await db.commit()
    return token


async def test_account_google_sign_in_is_audited_with_the_session(
    async_client, db_async
):
    user = await make_user(db_async)
    token = await challenge(db_async, user, "google-login")

    response = await async_client.post(ACCOUNT_FINISH, json={"challenge": token})

    assert response.status_code == 200, response.text
    (entry,) = await rows(db_async, user, "google_sign_in")
    assert fields(entry)["method"] == "google"
    assert fields(entry)["outcome"] == "ok"
    session_row = await service.get_session_by_secret(
        session=db_async, session_secret=response.json()["session_token"]
    )
    assert fields(entry)["session_id"] == str(session_row.id)
    text = json.dumps(entry.changes)
    assert user.email not in text
    assert token not in text


async def test_app_google_sign_in_is_audited_with_the_app(async_client, db_async):
    user = await make_user(db_async)
    token = await challenge(db_async, user, "gl:events")

    response = await async_client.post(EVENTS_FINISH, json={"challenge": token})

    assert response.status_code == 200, response.text
    (entry,) = await rows(db_async, user, "google_sign_in")
    assert fields(entry)["app"] == "events"
    assert fields(entry)["session_id"] == response.json()["session"]["id"]


async def test_a_refused_google_finish_is_audited_for_a_real_account(
    async_client, db_async
):
    user = await make_user(db_async)
    token = await challenge(db_async, user, "google-login", email="changed@example.org")

    response = await async_client.post(ACCOUNT_FINISH, json={"challenge": token})

    assert response.status_code == 403
    (entry,) = await rows(db_async, user, "sign_in_failed")
    assert fields(entry)["method"] == "google"
    assert fields(entry)["outcome"] == "failed"
    assert "changed@example.org" not in json.dumps(entry.changes)
    assert await rows(db_async, user, "google_sign_in") == []


async def test_a_refused_app_google_finish_is_audited(async_client, db_async):
    user = await make_user(db_async)
    user.is_active = False
    db_async.add(user)
    await db_async.commit()
    token = await challenge(db_async, user, "gl:events")

    response = await async_client.post(EVENTS_FINISH, json={"challenge": token})

    assert response.status_code == 403
    (entry,) = await rows(db_async, user, "sign_in_failed")
    assert fields(entry)["app"] == "events"
    assert fields(entry)["method"] == "google"


async def test_a_google_complete_with_the_wrong_browser_writes_no_row(
    async_client, db_async, monkeypatch
):
    monkeypatch.setattr(modern_service, "google_ready", lambda: None)
    before = (await db_async.execute(select(AuditEntry.id))).scalars().all()
    state = await modern_service.issue(
        db_async, "google", data={"binding": "a" * 64, "nonce": "n", "verifier": "v"}
    )
    await db_async.commit()

    response = await async_client.post(
        "/api/v1/auth/google/complete",
        json={"state": state, "code": "code", "browser_binding": "b" * 64},
    )

    assert response.status_code == 400
    after = (await db_async.execute(select(AuditEntry.id))).scalars().all()
    assert len(after) == len(before)


async def test_a_handoff_redeem_is_audited_with_the_app_and_session(
    async_client, db_async
):
    secret = await _account_session(db_async)
    state = _state()
    code = (await _start(async_client, secret, state, join=True)).json()["code"]

    redeemed = await _redeem(async_client, code, state)

    assert redeemed.status_code == 200, redeemed.text
    user = await db_async.scalar(
        select(User).where(User.email == "staffer@example.com")
    )
    (entry,) = await rows(db_async, user, "handoff_sign_in")
    assert fields(entry)["method"] == "handoff"
    assert fields(entry)["app"] == "events"
    assert fields(entry)["session_id"] == redeemed.json()["session"]["id"]
    text = json.dumps(entry.changes)
    assert code not in text
    assert state not in text
    assert redeemed.json()["session_token"] not in text


async def test_a_refused_handoff_for_a_real_account_is_audited(async_client, db_async):
    secret = await _account_session(db_async)
    code = (await _start(async_client, secret, _state(), join=True)).json()["code"]

    refused = await _redeem(async_client, code, _state())

    assert refused.status_code == 400
    user = await db_async.scalar(
        select(User).where(User.email == "staffer@example.com")
    )
    (entry,) = await rows(db_async, user, "sign_in_failed")
    assert fields(entry)["method"] == "handoff"
    assert fields(entry)["app"] == "events"


async def test_a_handoff_refused_before_an_account_is_named_writes_nothing(
    async_client, db_async
):
    secret = await _account_session(db_async)
    code = (await _start(async_client, secret, _state(), join=True)).json()["code"]
    user = await db_async.scalar(
        select(User).where(User.email == "staffer@example.com")
    )

    wrong_secret = await _redeem(async_client, code, _state(), secret="guessed-secret")
    unknown_code = await _redeem(async_client, "x" * 40, _state())

    assert wrong_secret.status_code == 401
    assert unknown_code.status_code == 400
    assert await rows(db_async, user, "sign_in_failed") == []


async def test_a_failed_audit_write_never_breaks_google_or_handoff(
    async_client, db_async, monkeypatch
):
    async def broken(*_args, **_kwargs):
        raise RuntimeError("audit table unavailable")

    monkeypatch.setattr(audit_service, "record_change", broken)
    user = await make_user(db_async)
    google = await async_client.post(
        EVENTS_FINISH, json={"challenge": await challenge(db_async, user, "gl:events")}
    )
    secret = await _account_session(db_async)
    state = _state()
    code = (await _start(async_client, secret, state, join=True)).json()["code"]
    handoff = await _redeem(async_client, code, state)

    assert google.status_code == 200, google.text
    assert handoff.status_code == 200, handoff.text
