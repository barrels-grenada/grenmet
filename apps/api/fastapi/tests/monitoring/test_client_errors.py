"""Phone-app error intake: a rate-limited, codes-only public write (issue #1703).

No cookie, no echo of the input, and nothing reaches Sentry except the five tags
the app sends (app, area, error_class, digest, release).
"""

import asyncio
import json
import logging
import os
import socket
import uuid
from collections.abc import AsyncIterator, Generator, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
import redis as redis_sync
from redis.asyncio.retry import Retry
from redis.backoff import NoBackoff

from src.monitoring import forward_budget, service
from src.monitoring.config import monitoring_settings
from src.monitoring.schemas import ClientErrorApp
from src.rate_limit import limiter
from src.redis_config import REQUEST_REDIS_TIMEOUT_SECONDS, redis_config
from src.telemetry import scrub_sentry_event
from src.utils.datetime import utc_now
from tests.dependency_policy import missing_dependency

ENDPOINT = "/api/v1/monitoring/public/client-errors"
DIGEST = "9f2c4a7b1e0d"


def _report(**overrides: Any) -> dict[str, Any]:
    now = utc_now()
    body: dict[str, Any] = {
        "app": "printix",
        "area": "offline-sync",
        "error_class": "TypeError",
        "digest": DIGEST,
        "occurred_at": (now - timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
        "release": "1.15.0",
        "count": 3,
    }
    body.update(overrides)
    return body


# Kept before any fixture swaps the function out, so the Redis tests use the real one.
_REAL_ADMIT = forward_budget.admit
REQUEST_BLOCK = {
    "url": "https://scan.example.test/api?token=abc",
    "headers": {"x": "y"},
}


def _real_redis_url() -> str:
    """``REDIS_URL`` once a server answers on it. Missing or dead: skip, or fail in CI."""
    url = os.environ.get("REDIS_URL")
    answered = False
    if url:
        # Generous: a busy runner must not read as a missing server.
        client = redis_sync.Redis.from_url(
            url, socket_connect_timeout=10, socket_timeout=10
        )
        try:
            answered = bool(client.ping())
        except redis_sync.RedisError:
            pass
        finally:
            client.close()
    if not url or not answered:
        missing_dependency("needs a reachable Redis server (REDIS_URL) (#4341)")
    return url


def _use_real_counter(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    url: str,
    test_name: str,
) -> None:
    """Point ``forward_budget`` at the real Redis, with keys of this test's own.

    Every worker shares one Redis, so a shared key lets one test spend another's
    count. A busy runner can also take longer to answer than production allows,
    and a timeout reads as "over the cap", so the limit is longer here.
    """
    monkeypatch.setattr(forward_budget, "_client", None)
    monkeypatch.setattr(redis_config, "REDIS_URL", url)
    monkeypatch.setattr(forward_budget, "REQUEST_REDIS_TIMEOUT_SECONDS", 10)
    prefix = f"test:{test_name}:{uuid.uuid4().hex}:"
    for name in ("FORWARDED_KEY", "DROPPED_KEY", "APP_KEY"):
        monkeypatch.setattr(
            forward_budget, name, prefix + getattr(forward_budget, name)
        )
    # Puts the reason for a "no" into the failure message.
    caplog.set_level(logging.INFO, logger=forward_budget.__name__)


class _FakeScope:
    def __init__(self) -> None:
        self.tags: dict[str, str] = {}
        self.fingerprint: list[str] | None = None
        self.processors: list[Any] = []

    def set_tag(self, key: str, value: str) -> None:
        self.tags[key] = value

    def add_event_processor(self, processor: Any) -> None:
        self.processors.append(processor)


class _Captured(list[tuple[str, dict[str, str], list[str] | None]]):
    """Each captured message is (text, tags, fingerprint); `events` holds the processed event."""

    events: list[dict[str, Any]]

    def __init__(self) -> None:
        super().__init__()
        self.events = []


@pytest.fixture
def sentry(monkeypatch: pytest.MonkeyPatch) -> _Captured:
    """Sentry switched on, with the hourly cap admitting everything."""
    scopes: list[_FakeScope] = []
    captured = _Captured()

    @contextmanager
    def new_scope() -> Iterator[_FakeScope]:
        scope = _FakeScope()
        scopes.append(scope)
        yield scope
        scopes.pop()

    def capture_message(message: str, **_options: object) -> None:
        scope = scopes[-1]
        captured.append((message, dict(scope.tags), scope.fingerprint))
        event: dict[str, Any] = {"message": message, "request": dict(REQUEST_BLOCK)}
        for processor in scope.processors:
            event = processor(event, {})
        captured.events.append(event)

    async def admit_all(_now: Any = None, _app: Any = None) -> bool:
        return True

    async def note_dropped(_now: Any = None) -> None:
        return None

    monkeypatch.setattr(service.sentry_sdk, "is_initialized", lambda: True)
    monkeypatch.setattr(service.sentry_sdk, "new_scope", new_scope)
    monkeypatch.setattr(service.sentry_sdk, "capture_message", capture_message)
    seen_ids: set[str] = set()

    async def already_seen(report_id: str) -> bool:
        return report_id in seen_ids

    async def mark_seen(report_id: str) -> None:
        seen_ids.add(report_id)

    monkeypatch.setattr(forward_budget, "admit", admit_all)
    monkeypatch.setattr(forward_budget, "already_seen", already_seen)
    monkeypatch.setattr(forward_budget, "mark_seen", mark_seen)
    monkeypatch.setattr(forward_budget, "note_dropped", note_dropped)
    return captured


@pytest.fixture
def limits_on(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(limiter, "enabled", True)
    limiter.reset()
    yield
    limiter.reset()
    monkeypatch.setattr(limiter, "enabled", False)


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_accepts_a_codes_only_report_with_204_and_no_cookie(
    async_client: httpx.AsyncClient, sentry: list[Any]
) -> None:
    response = await async_client.post(ENDPOINT, json=_report())

    assert response.status_code == 204
    assert response.content == b""
    assert "set-cookie" not in response.headers
    assert len(sentry) == 1


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_sentry_gets_only_the_five_allowed_tags(
    async_client: httpx.AsyncClient, sentry: list[Any]
) -> None:
    await async_client.post(ENDPOINT, json=_report())

    _message, tags, fingerprint = sentry[0]
    assert tags == {
        "app": "printix",
        "area": "offline-sync",
        "error_class": "TypeError",
        "digest": DIGEST,
        "release": "1.15.0",
    }
    assert fingerprint == [
        "client-error",
        "printix",
        "offline-sync",
        "TypeError",
        DIGEST,
    ]


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_sentry_event_survives_the_privacy_scrubber_with_its_tags(
    async_client: httpx.AsyncClient, sentry: list[Any]
) -> None:
    await async_client.post(ENDPOINT, json=_report(release=None, digest=None))
    _message, tags, _fingerprint = sentry[0]

    event = scrub_sentry_event({"tags": dict(tags), "extra": {"x": "y"}}, {})

    assert event is not None
    assert event["tags"] == {
        "app": "printix",
        "area": "offline-sync",
        "error_class": "TypeError",
    }
    assert "extra" not in event


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
@pytest.mark.parametrize(
    "extra_field",
    ["message", "stack", "url", "user_id", "scanned_value", "email", "secret"],
)
async def test_rejects_any_field_outside_the_schema(
    async_client: httpx.AsyncClient, sentry: list[Any], extra_field: str
) -> None:
    response = await async_client.post(
        ENDPOINT, json=_report(**{extra_field: "private text"})
    )

    assert response.status_code == 422
    assert sentry == []


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
@pytest.mark.parametrize(
    "override",
    [
        {"app": "gms"},
        {"area": "Scan Value 4711"},
        {"area": "a" * 41},
        {"error_class": "Error: 12345678901"},
        {"error_class": ""},
        {"digest": "NOT-HEX"},
        {"digest": "abc"},
        {"release": "x" * 33},
        {"count": 0},
        {"count": 51},
        {"occurred_at": None},
    ],
)
async def test_rejects_values_outside_their_rules(
    async_client: httpx.AsyncClient, sentry: list[Any], override: dict[str, Any]
) -> None:
    response = await async_client.post(ENDPOINT, json=_report(**override))

    assert response.status_code == 422
    assert sentry == []


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
@pytest.mark.usefixtures("sentry")
async def test_accepts_the_edges_of_the_count_range(
    async_client: httpx.AsyncClient,
) -> None:
    assert (await async_client.post(ENDPOINT, json=_report(count=1))).status_code == 204
    assert (
        await async_client.post(ENDPOINT, json=_report(count=50))
    ).status_code == 204


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_rejects_a_timestamp_older_than_a_day(
    async_client: httpx.AsyncClient, sentry: list[Any]
) -> None:
    old = (utc_now() - timedelta(hours=25)).strftime("%Y-%m-%dT%H:%M:%S.000Z")

    response = await async_client.post(ENDPOINT, json=_report(occurred_at=old))

    assert response.status_code == 422
    assert sentry == []


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_rejects_a_timestamp_in_the_future(
    async_client: httpx.AsyncClient, sentry: list[Any]
) -> None:
    ahead = (utc_now() + timedelta(minutes=10)).strftime("%Y-%m-%dT%H:%M:%S.000Z")

    response = await async_client.post(ENDPOINT, json=_report(occurred_at=ahead))

    assert response.status_code == 422
    assert sentry == []


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_the_largest_legitimate_report_fits_far_under_the_cap(
    async_client: httpx.AsyncClient, sentry: list[Any]
) -> None:
    # Every field at its maximum length: the edge limit (4096) and this cap (2048)
    # must both stay well above it (#2231).
    report = _report(
        area="a" * 40,
        error_class="E" * 64,
        digest="f" * 64,
        release="r" * 32,
        count=50,
    )
    body = json.dumps(report, separators=(",", ":"))
    assert len(body) < service.CLIENT_ERROR_MAX_BYTES // 2

    response = await async_client.post(
        ENDPOINT, content=body, headers={"content-type": "application/json"}
    )

    assert response.status_code == 204
    assert len(sentry) == 1


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_refuses_a_body_over_the_size_cap_before_parsing(
    async_client: httpx.AsyncClient, sentry: list[Any]
) -> None:
    padded = '{"app":"printix","pad":"' + "x" * 3000 + '"}'

    response = await async_client.post(
        ENDPOINT, content=padded, headers={"content-type": "application/json"}
    )

    assert response.status_code == 413
    assert sentry == []


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_refuses_text_that_is_not_a_report(
    async_client: httpx.AsyncClient, sentry: list[Any]
) -> None:
    response = await async_client.post(
        ENDPOINT, content=b"not json", headers={"content-type": "text/plain"}
    )

    assert response.status_code == 422
    assert sentry == []


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
@pytest.mark.usefixtures("sentry")
async def test_error_answers_never_echo_the_input(
    async_client: httpx.AsyncClient,
) -> None:
    marker = "SCANNED-VALUE-4711-MARKER"

    response = await async_client.post(ENDPOINT, json=_report(app=marker))

    assert response.status_code == 422
    assert marker not in response.text


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_without_sentry_the_report_is_accepted_and_logs_no_input(
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(service.sentry_sdk, "is_initialized", lambda: False)
    caplog.set_level(logging.DEBUG)

    response = await async_client.post(ENDPOINT, json=_report(area="offline-live"))

    assert response.status_code == 204
    assert "offline-live" not in caplog.text
    assert "TypeError" not in caplog.text


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
@pytest.mark.usefixtures("sentry", "memory_limiter", "limits_on")
async def test_rate_limit_answers_429_after_thirty_a_minute(
    async_client: httpx.AsyncClient,
) -> None:
    statuses = [
        (await async_client.post(ENDPOINT, json=_report())).status_code
        for _ in range(31)
    ]

    assert statuses[:30] == [204] * 30
    assert statuses[30] == 429


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_the_request_block_never_reaches_sentry(
    async_client: httpx.AsyncClient, sentry: _Captured
) -> None:
    await async_client.post(ENDPOINT, json=_report())

    assert len(sentry.events) == 1
    assert "request" not in sentry.events[0]
    assert "url" not in str(sentry.events[0])


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_cap_reached_answers_202_and_forwards_nothing(
    async_client: httpx.AsyncClient,
    sentry: _Captured,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dropped: list[bool] = []

    async def over_cap(_now: Any = None, _app: Any = None) -> bool:
        return False

    async def count_dropped(_now: Any = None) -> None:
        dropped.append(True)

    monkeypatch.setattr(forward_budget, "admit", over_cap)
    monkeypatch.setattr(forward_budget, "note_dropped", count_dropped)

    response = await async_client.post(ENDPOINT, json=_report())

    assert response.status_code == 202
    assert sentry == []
    assert dropped == [True]


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_unreachable_redis_forwards_nothing(
    async_client: httpx.AsyncClient,
    sentry: _Captured,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(forward_budget, "admit", _REAL_ADMIT)
    monkeypatch.setattr(forward_budget, "_client", None)
    monkeypatch.setattr(redis_config, "REDIS_URL", "redis://127.0.0.1:1/0")

    response = await async_client.post(ENDPOINT, json=_report())

    assert response.status_code == 202
    assert sentry == []


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_no_shared_counter_configured_forwards_nothing(
    async_client: httpx.AsyncClient,
    sentry: _Captured,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(forward_budget, "admit", _REAL_ADMIT)
    monkeypatch.setattr(forward_budget, "_client", None)
    monkeypatch.setattr(redis_config, "REDIS_URL", None)

    response = await async_client.post(ENDPOINT, json=_report())

    assert response.status_code == 202
    assert sentry == []


@pytest.fixture
def silent_redis_url() -> Generator[str]:
    """A TCP server that accepts connections and never answers, like a hung Redis."""
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.bind(("127.0.0.1", 0))
    server.listen(16)
    try:
        yield f"redis://127.0.0.1:{server.getsockname()[1]}/0"
    finally:
        server.close()


def test_the_counter_uses_the_request_path_time_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(forward_budget, "_client", None)
    monkeypatch.setattr(redis_config, "REDIS_URL", "redis://127.0.0.1:1/0")

    client = forward_budget._redis()

    assert client is not None
    kwargs = client.connection_pool.connection_kwargs
    assert kwargs["socket_timeout"] == REQUEST_REDIS_TIMEOUT_SECONDS
    assert kwargs["socket_connect_timeout"] == REQUEST_REDIS_TIMEOUT_SECONDS


@pytest.mark.asyncio
async def test_a_redis_that_answers_too_slowly_forwards_nothing(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    silent_redis_url: str,
) -> None:
    monkeypatch.setattr(forward_budget, "_client", None)
    monkeypatch.setattr(redis_config, "REDIS_URL", silent_redis_url)
    caplog.set_level(logging.INFO, logger=forward_budget.__name__)
    client = forward_budget._redis()
    assert client is not None
    # One attempt, so the wait is the production limit once and not once per retry.
    client.set_retry(Retry(NoBackoff(), 0))

    # Without a limit this would wait forever.
    async with asyncio.timeout(5):
        assert await forward_budget.admit() is False

    assert "the shared counter did not answer" in caplog.text


@pytest.mark.asyncio
async def test_the_hourly_count_is_shared_and_stops_at_the_cap(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _use_real_counter(monkeypatch, caplog, _real_redis_url(), "hourly-count")
    monkeypatch.setattr(monitoring_settings, "CLIENT_ERROR_FORWARD_PER_HOUR", 2)
    hour = datetime(2090, 1, 1, 0, tzinfo=UTC)

    results = [await forward_budget.admit(hour) for _ in range(3)]
    await forward_budget.note_dropped(hour)

    assert results == [True, True, False], f"counter log: {caplog.messages}"


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_a_repeated_report_id_is_accepted_but_forwarded_once(
    async_client: httpx.AsyncClient, sentry: _Captured
) -> None:
    body = _report(id="0a1b2c3d-1111-4222-8333-444455556666")

    first = await async_client.post(ENDPOINT, json=body)
    second = await async_client.post(ENDPOINT, json=body)

    assert first.status_code == 204
    assert second.status_code == 204
    assert len(sentry) == 1
    assert "0a1b2c3d" not in str(sentry.events)


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_a_report_kept_back_is_not_remembered_so_its_retry_is_forwarded(
    async_client: httpx.AsyncClient,
    sentry: _Captured,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    answers = iter([False, True])

    async def admit(_now: Any = None, _app: Any = None) -> bool:
        return next(answers)

    monkeypatch.setattr(forward_budget, "admit", admit)
    body = _report(id="retry-me-0001")

    first = await async_client.post(ENDPOINT, json=body)
    second = await async_client.post(ENDPOINT, json=body)

    assert first.status_code == 202
    assert second.status_code == 204
    assert len(sentry) == 1


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
@pytest.mark.parametrize("bad", ["short", "x" * 65, "has space here", "a/b/c/d/e/f/g"])
async def test_rejects_a_report_id_outside_its_rule(
    async_client: httpx.AsyncClient, sentry: _Captured, bad: str
) -> None:
    response = await async_client.post(ENDPOINT, json=_report(id=bad))

    assert response.status_code == 422
    assert sentry == []


def test_the_reserve_and_the_pool_add_up_to_the_hourly_cap(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(monitoring_settings, "CLIENT_ERROR_FORWARD_PER_HOUR", 601)

    reserved = forward_budget.reserved_per_app()
    apps = len(ClientErrorApp)

    assert reserved * apps + forward_budget.shared_pool() == 601
    assert reserved > 0
    assert forward_budget.shared_pool() > 0


@pytest.mark.asyncio
async def test_one_noisy_app_cannot_use_another_apps_reserve(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _use_real_counter(monkeypatch, caplog, _real_redis_url(), "app-reserve")
    monkeypatch.setattr(monitoring_settings, "CLIENT_ERROR_FORWARD_PER_HOUR", 8)
    hour = datetime(2090, 1, 1, 0, tzinfo=UTC)

    # reserve 2 per app, pool 4: the noisy app gets 2 + 4 and no more.
    noisy = [await forward_budget.admit(hour, ClientErrorApp.PRINTIX) for _ in range(8)]
    quiet = await forward_budget.admit(hour, ClientErrorApp.EVENTS_SCANNER)

    assert noisy == [True] * 6 + [False] * 2, f"counter log: {caplog.messages}"
    assert quiet is True, f"counter log: {caplog.messages}"


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_accepts_a_timestamp_slightly_ahead_within_the_clock_skew(
    async_client: httpx.AsyncClient, sentry: _Captured
) -> None:
    ahead = (utc_now() + timedelta(minutes=2)).strftime("%Y-%m-%dT%H:%M:%S.000Z")

    response = await async_client.post(ENDPOINT, json=_report(occurred_at=ahead))

    assert response.status_code == 204
    assert len(sentry) == 1


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_refuses_a_timestamp_beyond_the_clock_skew(
    async_client: httpx.AsyncClient, sentry: _Captured
) -> None:
    ahead = (utc_now() + timedelta(minutes=6)).strftime("%Y-%m-%dT%H:%M:%S.000Z")

    response = await async_client.post(ENDPOINT, json=_report(occurred_at=ahead))

    assert response.status_code == 422
    assert sentry == []


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_a_body_streamed_without_content_length_is_still_capped(
    async_client: httpx.AsyncClient, sentry: _Captured
) -> None:
    async def chunks() -> AsyncIterator[bytes]:
        yield b'{"app":"printix","pad":"'
        for _ in range(40):
            yield b"x" * 100
        yield b'"}'

    response = await async_client.post(
        ENDPOINT,
        content=chunks(),
        headers={"content-type": "application/json"},
    )

    assert response.status_code == 413
    assert sentry == []


@pytest.mark.usefixtures("db_async")
@pytest.mark.asyncio
async def test_a_single_oversized_chunk_is_refused_before_it_is_buffered(
    async_client: httpx.AsyncClient, sentry: _Captured
) -> None:
    async def one_big_chunk() -> AsyncIterator[bytes]:
        yield b'{"app":"printix","pad":"' + b"x" * (64 * 1024) + b'"}'

    response = await async_client.post(
        ENDPOINT,
        content=one_big_chunk(),
        headers={"content-type": "application/json"},
    )

    assert response.status_code == 413
    assert sentry == []
