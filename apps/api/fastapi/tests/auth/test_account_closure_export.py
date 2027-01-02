"""Download during the restore window (#5140)."""

import asyncio
from datetime import timedelta
from unittest.mock import AsyncMock

import httpx
import pytest
from fakeredis import FakeAsyncRedis
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import app_service, lockout, personal_export
from src.auth.closure_models import AccountClosure
from src.auth.models import Session as AuthSession
from src.auth.models import User
from src.auth.modern_models import AuthChallenge
from src.auth.modern_service import digest
from src.email_config import email_settings
from src.events.models import MemberProfile
from src.feature_flags import service as feature_flag_service
from src.feature_flags.models import FeatureFlag
from src.feature_flags.releases import ACCOUNT_RESTORE
from src.main import app
from src.notifications import dispatch
from src.organisations import grants
from src.subscriptions.constants import NEWSLETTER_LIST_KEY
from src.utils.datetime import utc_now
from tests.auth.closure_support import CLOSED, CODE, ME, close, headers_of, proof_of
from tests.auth.test_account_closure import _reader
from tests.auth.test_personal_export_route import _notices
from tests.factories import make_user

EXPORT = f"{CLOSED}/export"


@pytest.fixture(autouse=True)
def _codes(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(app_service, "new_code", lambda: CODE)


async def test_only_the_owner_and_restore_still_works(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user, other = await make_user(db_async), await make_user(db_async)
    for person, name in ((user, "OwnerBio"), (other, "OtherBio")):
        db_async.add(
            MemberProfile(
                user_id=person.id, handle=name.lower(), display_name=name, bio=name
            )
        )
        await _reader(db_async, person.email, NEWSLETTER_LIST_KEY)
        await close(async_client, person)
    body = {"proof": await proof_of(async_client, user.email)}
    response = await async_client.post(EXPORT, json=body)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["content-disposition"].startswith("attachment;")
    assert not response.cookies
    assert response.json()["sections"][0]["rows"][0]["email"] == user.email
    assert "sessions" not in {row["key"] for row in response.json()["sections"]}
    assert "OwnerBio" in response.text
    assert "mailing_lists" in response.text
    assert other.email not in response.text
    assert "OtherBio" not in response.text
    await db_async.refresh(user)
    assert not user.is_active
    (audit,) = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.entity_id == str(user.id),
                AuditEntry.record_type == "personal_export",
            )
        )
    ).all()
    assert audit.actor_user_id == user.id
    (mail,) = await _notices(db_async, user.email)
    assert mail.transactional
    assert "/restore" in str(mail.props)
    monkeypatch.setattr(
        type(email_settings), "emails_enabled", property(lambda _self: True)
    )
    assert await dispatch._outbound_skip_reason(db_async, mail, "requested") is None
    assert (await async_client.post(f"{CLOSED}/restore", json=body)).status_code == 200
    assert (await async_client.post(EXPORT, json=body)).status_code == 400


@pytest.mark.parametrize(
    ("case", "expected"),
    [
        ("wrong", 400),
        ("expired", 400),
        ("date", 409),
        ("restore", 400),
        ("wipe", 400),
        ("address", 409),
        ("active", 409),
        ("another closing", 409),
    ],
)
async def test_refuses_stale_proof(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    case: str,
    expected: int,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = await make_user(db_async)
    await close(async_client, user)
    proof = await proof_of(async_client, user.email)
    await db_async.refresh(user)
    assert not user.is_active
    past = utc_now() - timedelta(minutes=1)
    if case == "wrong":
        proof = "x" * 40
    elif case == "expired":
        await db_async.execute(
            update(AuthChallenge)
            .where(AuthChallenge.token_hash == digest(proof))
            .values(expires_at=past)
        )
    elif case == "another closing":
        challenge = await db_async.scalar(
            select(AuthChallenge).where(AuthChallenge.token_hash == digest(proof))
        )
        assert challenge is not None
        challenge.data = {**challenge.data, "closure": str(user.id)}
    elif case == "date":
        await db_async.execute(
            update(AccountClosure)
            .where(AccountClosure.user_id == user.id)
            .values(wipe_at=past)
        )
    elif case in ("restore", "wipe"):
        another = await proof_of(async_client, user.email)
        assert (
            await async_client.post(f"{CLOSED}/{case}", json={"proof": another})
        ).status_code == 200
    elif case == "address":
        user.email = "changed@example.com"
    else:
        user.is_active = True
    await db_async.commit()
    count = AsyncMock(return_value=0)
    monkeypatch.setattr(
        lockout.personal_export_start_limit, "retry_after_for_attempt", count
    )
    result = await async_client.post(EXPORT, json={"proof": proof})
    assert result.status_code == expected
    count.assert_not_awaited()


async def test_shared_limit(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    headers = await headers_of(async_client, user.email)
    assert (await async_client.post(f"{ME}/export", headers=headers)).status_code == 200
    await close(async_client, user)
    body = {"proof": await proof_of(async_client, user.email), "format": "html"}
    for _ in range(4):
        result = await async_client.post(EXPORT, json=body)
        assert result.headers["content-type"].startswith("text/html")
    refused = await async_client.post(EXPORT, json=body)
    assert refused.status_code == 429
    assert int(refused.headers["retry-after"]) > 0
    assert len(await _notices(db_async, user.email)) == 5


@pytest.mark.parametrize("case", ["restore", "wipe", "address", "failed", "gone"])
async def test_no_delivery(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    case: str,
) -> None:
    user = await make_user(db_async)
    email = user.email
    await close(async_client, user)
    body = {"proof": await proof_of(async_client, email)}
    original = personal_export.run_in_threadpool

    async def render(*args, **kwargs):
        if case == "failed":
            raise RuntimeError("render failed")
        file = await original(*args, **kwargs)
        if case == "address":
            await db_async.execute(
                update(User).where(User.id == user.id).values(email="new@example.com")
            )
            await db_async.commit()
        elif case in ("restore", "wipe"):
            assert (
                await async_client.post(f"{CLOSED}/{case}", json=body)
            ).status_code == 200
        return file

    async def disconnected(scope, receive, send):
        complete = False

        async def receive_then_leave():
            nonlocal complete
            if complete:
                return {"type": "http.disconnect"}
            message = await receive()
            complete = not message.get("more_body", False)
            return message

        await app(scope, receive_then_leave, send)

    monkeypatch.setattr(personal_export, "run_in_threadpool", render)
    if case == "failed":
        with pytest.raises(RuntimeError, match="render failed"):
            await async_client.post(EXPORT, json=body)
    elif case == "gone":
        async with (
            FakeAsyncRedis(decode_responses=True) as redis,
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=disconnected), base_url="http://test"
            ) as client,
        ):
            limit = lockout.personal_export_start_limit
            monkeypatch.setattr(limit, "_client", redis)
            monkeypatch.setattr(limit, "_enabled", True)
            monkeypatch.setattr(limit, "_max", 1)
            response = await client.post(EXPORT, json=body)
            assert response.status_code == 499
            assert not response.content
            assert (await async_client.post(EXPORT, json=body)).status_code == 429
    else:
        response = await async_client.post(EXPORT, json=body)
        assert (
            response.status_code == {"address": 409, "restore": 400, "wipe": 409}[case]
        )
        assert "content-disposition" not in response.headers
    assert not await _notices(db_async, email)
    assert (
        await db_async.scalar(
            select(AuditEntry).where(
                AuditEntry.entity_id == str(user.id),
                AuditEntry.record_type == "personal_export",
            )
        )
        is None
    )


async def test_only_one_fifth_download(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = await make_user(db_async)
    await close(async_client, user)
    body = {"proof": await proof_of(async_client, user.email)}
    for _ in range(4):
        assert (await async_client.post(EXPORT, json=body)).status_code == 200
    ready = asyncio.Barrier(2)
    original = personal_export.run_in_threadpool

    async def render(*args, **kwargs):
        file = await original(*args, **kwargs)
        await asyncio.wait_for(ready.wait(), timeout=5)
        return file

    monkeypatch.setattr(personal_export, "run_in_threadpool", render)
    results = await asyncio.gather(
        *(async_client.post(EXPORT, json=body) for _ in range(2))
    )
    assert sorted(r.status_code for r in results) == [200, 429]
    assert sum("content-disposition" in r.headers for r in results) == 1
    audits = await db_async.scalars(
        select(AuditEntry.id).where(
            AuditEntry.entity_id == str(user.id),
            AuditEntry.record_type == "personal_export",
        )
    )
    assert len(audits.all()) == 5
    assert len(await _notices(db_async, user.email)) == 5


async def test_switch_off_keeps_an_existing_window_and_unverified_lists_private(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async, verified=False)
    await _reader(db_async, user.email, NEWSLETTER_LIST_KEY)
    await close(async_client, user)
    db_async.add(FeatureFlag(key=ACCOUNT_RESTORE.key, enabled=False))
    await db_async.commit()
    feature_flag_service.clear_cache()
    try:
        body = {"proof": await proof_of(async_client, user.email)}
        response = await async_client.post(EXPORT, json=body)
        assert response.status_code == 200
        assert "mailing_lists" not in response.text
        assert (await async_client.post(f"{CLOSED}/wipe", json=body)).status_code == 200
    finally:
        feature_flag_service.clear_cache()


@pytest.mark.parametrize("closed", [False, True])
async def test_twenty_starts_per_hour(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    closed: bool,
) -> None:
    user = await make_user(db_async)
    redis = FakeAsyncRedis(decode_responses=True)
    limit = lockout.personal_export_start_limit
    monkeypatch.setattr(limit, "_client", redis)
    monkeypatch.setattr(limit, "_enabled", True)
    if closed:
        await close(async_client, user)
        path, headers = EXPORT, {}
        body = {"proof": await proof_of(async_client, user.email)}
        invalid = await async_client.post(path, json={"proof": "x" * 40})
        assert invalid.status_code == 400
        assert await redis.dbsize() == 0
    else:
        path, headers = f"{ME}/export", await headers_of(async_client, user.email)
        body = {}

    with monkeypatch.context() as patch:
        patch.setattr(
            personal_export,
            "build_export",
            AsyncMock(side_effect=RuntimeError("build failed")),
        )
        with pytest.raises(RuntimeError, match="build failed"):
            await async_client.post(path, headers=headers, json=body)

    key = limit._fail_key(str(user.id))
    assert await redis.get(key) == "1"
    assert 3590 <= await redis.ttl(key) <= 3600
    assert await redis.pexpire(key, 120_000)
    assert not await _notices(db_async, user.email)
    assert (
        await db_async.scalar(
            select(AuditEntry.id).where(AuditEntry.record_type == "personal_export")
        )
        is None
    )
    for _ in range(18):
        assert await limit.allow(str(user.id))
    assert (
        await async_client.post(path, headers=headers, json=body)
    ).status_code == 200
    monkeypatch.setattr(
        grants, "lock_user", AsyncMock(side_effect=AssertionError("account lock"))
    )
    monkeypatch.setattr(
        personal_export,
        "require_download_allowed",
        AsyncMock(side_effect=AssertionError("row lock")),
    )
    response = await async_client.post(path, headers=headers, json=body)
    assert response.status_code == 429
    assert "20" in response.json()["detail"]
    assert 110 <= int(response.headers["retry-after"]) <= 120


async def test_session_ends_during_rendering(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = await make_user(db_async)
    headers = await headers_of(async_client, user.email)
    original = personal_export.run_in_threadpool

    async def render(*args, **kwargs):
        file = await original(*args, **kwargs)
        await db_async.execute(
            update(AuthSession)
            .where(AuthSession.user_id == user.id)
            .values(revoked_at=utc_now())
        )
        await db_async.commit()
        return file

    monkeypatch.setattr(personal_export, "run_in_threadpool", render)
    response = await async_client.post(f"{ME}/export", headers=headers)
    assert response.status_code == 403
    assert response.json()["code"] == "recent_sign_in_required"
    assert "content-disposition" not in response.headers
    assert not await _notices(db_async, user.email)
    assert (
        await db_async.scalar(
            select(AuditEntry.id).where(AuditEntry.record_type == "personal_export")
        )
        is None
    )
