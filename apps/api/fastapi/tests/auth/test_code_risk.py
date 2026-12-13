"""Turnstile on the emailed sign-in code start only on a risk signal (#3086).

The decision is the server's. It fails closed: no Redis, or a Redis that errors,
means the check is required. Every request counts, passed or not.
"""

import httpx
import pytest
from fakeredis import FakeAsyncRedis

from src import turnstile
from src.auth import app_service, modern
from src.auth.code_risk import (
    ADDRESS_FREE_REQUESTS,
    MAILBOX_FREE_REQUESTS,
    CodeRequestRisk,
    in_flagged_network,
)

START = "/api/v1/auth/email-code/start"


@pytest.fixture(autouse=True)
def sent_checks(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    monkeypatch.setattr(app_service, "send_email", lambda **_: None)
    monkeypatch.setattr(
        turnstile.turnstile_settings, "AUTH_TURNSTILE_SECRET_KEY", "auth-secret"
    )
    monkeypatch.setattr(
        turnstile.turnstile_settings, "AUTH_TURNSTILE_FLAGGED_NETWORKS", ""
    )
    tokens: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        form = httpx.QueryParams(request.content.decode())
        tokens.append(form.get("response", ""))
        return httpx.Response(200, json={"success": form.get("response") == "good"})

    monkeypatch.setattr(turnstile, "_transport", httpx.MockTransport(handler))
    return tokens


def _use_redis(monkeypatch: pytest.MonkeyPatch) -> FakeAsyncRedis:
    redis = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(
        modern, "code_request_risk", CodeRequestRisk(redis_url=None, client=redis)
    )
    return redis


async def _start(client, email: str, token: str | None = None):
    body = {"email": email}
    if token:
        body["turnstile_token"] = token
    return await client.post(START, json=body)


@pytest.mark.asyncio
async def test_first_request_needs_no_check(
    async_client, db_async, monkeypatch, sent_checks
):
    _ = db_async
    _use_redis(monkeypatch)
    response = await _start(async_client, "first@example.com")
    assert response.status_code == 200
    assert sent_checks == []


@pytest.mark.asyncio
async def test_repeated_requests_for_a_mailbox_need_the_check(
    async_client, db_async, monkeypatch, sent_checks
):
    _ = db_async
    _use_redis(monkeypatch)
    for _attempt in range(MAILBOX_FREE_REQUESTS):
        assert (await _start(async_client, "again@example.com")).status_code == 200
    refused = await _start(async_client, "again@example.com")
    assert refused.status_code == 400
    assert refused.json()["detail"] == "Verification failed"
    passed = await _start(async_client, "again@example.com", "good")
    assert passed.status_code == 200
    assert sent_checks == ["good"]


@pytest.mark.asyncio
async def test_repeated_requests_from_one_address_need_the_check(
    async_client, db_async, monkeypatch
):
    _ = db_async
    _use_redis(monkeypatch)
    for number in range(ADDRESS_FREE_REQUESTS):
        response = await _start(async_client, f"person{number}@example.com")
        assert response.status_code == 200
    refused = await _start(async_client, "one-more@example.com")
    assert refused.status_code == 400


@pytest.mark.asyncio
async def test_aliases_of_one_mailbox_count_together(
    async_client, db_async, monkeypatch
):
    _ = db_async
    _use_redis(monkeypatch)
    for email in ("a.l.i.c.e@gmail.com", "alice+x@gmail.com"):
        assert (await _start(async_client, email)).status_code == 200
    assert (await _start(async_client, "alice@googlemail.com")).status_code == 400


@pytest.mark.asyncio
async def test_a_skipped_check_still_counts(async_client, db_async, monkeypatch):
    """A bot that never sends a token cannot reset its count by being refused."""
    _ = db_async
    redis = _use_redis(monkeypatch)
    for _attempt in range(MAILBOX_FREE_REQUESTS + 3):
        await _start(async_client, "bot@example.com")
    count = await redis.get("coderisk:mbx:bot@example.com")
    assert int(count) == MAILBOX_FREE_REQUESTS + 3


@pytest.mark.asyncio
async def test_flagged_network_always_needs_the_check(
    async_client, db_async, monkeypatch
):
    _ = db_async
    _use_redis(monkeypatch)
    monkeypatch.setattr(
        turnstile.turnstile_settings,
        "AUTH_TURNSTILE_FLAGGED_NETWORKS",
        "10.0.0.0/8, nonsense, 127.0.0.0/8, ::1/128",
    )
    response = await _start(async_client, "flagged@example.com")
    assert response.status_code == 400


def test_flagged_network_matching():
    assert in_flagged_network("192.0.2.9", "192.0.2.0/24")
    assert not in_flagged_network("192.0.3.9", "192.0.2.0/24")
    assert in_flagged_network("2001:db8:1:2::/64", "2001:db8::/32")
    assert not in_flagged_network("192.0.2.9", "2001:db8::/32")
    assert not in_flagged_network("192.0.2.9", "")
    assert not in_flagged_network("not-an-address", "192.0.2.0/24")
    assert not in_flagged_network(None, "192.0.2.0/24")


@pytest.mark.asyncio
async def test_no_redis_means_always_on(async_client, db_async, monkeypatch):
    _ = db_async
    monkeypatch.setattr(modern, "code_request_risk", CodeRequestRisk(redis_url=None))
    response = await _start(async_client, "noredis@example.com")
    assert response.status_code == 400
    assert (
        await _start(async_client, "noredis@example.com", "good")
    ).status_code == 200


@pytest.mark.asyncio
async def test_redis_down_fails_closed(async_client, db_async, monkeypatch):
    _ = db_async

    class Broken:
        def pipeline(self, *_args, **_kwargs):
            raise ConnectionError("store down")

    monkeypatch.setattr(
        modern, "code_request_risk", CodeRequestRisk(redis_url=None, client=Broken())
    )
    response = await _start(async_client, "down@example.com")
    assert response.status_code == 400
    assert (await _start(async_client, "down@example.com", "good")).status_code == 200


@pytest.mark.asyncio
async def test_no_secret_skips_the_check_and_the_counting(
    async_client, db_async, monkeypatch
):
    _ = db_async
    redis = _use_redis(monkeypatch)
    monkeypatch.setattr(turnstile.turnstile_settings, "AUTH_TURNSTILE_SECRET_KEY", None)
    assert (await _start(async_client, "plain@example.com")).status_code == 200
    assert await redis.keys("coderisk:*") == []


@pytest.mark.asyncio
async def test_reply_does_not_depend_on_the_account(
    async_client, db_async, monkeypatch
):
    """Known and unknown addresses are counted and refused the same way."""
    _ = db_async
    _use_redis(monkeypatch)
    replies = []
    for email in ("nobody@example.com", "admin@example.com"):
        for _attempt in range(MAILBOX_FREE_REQUESTS):
            await _start(async_client, email)
        replies.append(await _start(async_client, email))
    assert [reply.status_code for reply in replies] == [400, 400]
    assert replies[0].json() == replies[1].json()
