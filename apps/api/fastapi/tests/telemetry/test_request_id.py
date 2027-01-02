"""Request IDs tie a response, its log lines and its Sentry events together."""

import asyncio
import logging
from collections.abc import AsyncIterator

import httpx
import pytest
from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from starlette.types import Message, Receive, Scope, Send

from src.config import settings
from src.main import RequestLoggingMiddleware, app, unhandled_exception_handler
from src.request_context import (
    REQUEST_ID_HEADER,
    RequestIdFilter,
    bind_request_id,
    current_request_id,
    reset_request_id,
    resolve_request_id,
)
from src.telemetry import scrub_sentry_event

HEALTH = f"{settings.API_V1_STR}/utils/health-check/"


@pytest.fixture
async def client() -> httpx.AsyncClient:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as http:
        yield http


async def test_response_carries_a_generated_request_id(
    client: httpx.AsyncClient,
) -> None:
    first = await client.get(HEALTH)
    second = await client.get(HEALTH)
    assert len(first.headers[REQUEST_ID_HEADER]) == 32
    assert first.headers[REQUEST_ID_HEADER] != second.headers[REQUEST_ID_HEADER]


async def test_a_well_formed_incoming_id_is_reused(client: httpx.AsyncClient) -> None:
    response = await client.get(HEALTH, headers={REQUEST_ID_HEADER: "web-4f9a2c71"})
    assert response.headers[REQUEST_ID_HEADER] == "web-4f9a2c71"


@pytest.mark.parametrize(
    "incoming",
    ["short", "x" * 65, "has spaces in it", "semi;colon-injection"],
)
async def test_a_malformed_incoming_id_is_replaced(
    client: httpx.AsyncClient, incoming: str
) -> None:
    response = await client.get(HEALTH, headers={REQUEST_ID_HEADER: incoming})
    assert response.headers[REQUEST_ID_HEADER] != incoming
    assert len(response.headers[REQUEST_ID_HEADER]) == 32


async def test_the_request_log_line_names_the_id(
    client: httpx.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    # Bootstrapping the test database runs Alembic's fileConfig, which disables
    # loggers that already exist; re-enable ours so this test is order-independent.
    request_logger = logging.getLogger("src.request")
    request_logger.disabled = False
    with caplog.at_level(logging.INFO, logger="src.request"):
        response = await client.get(HEALTH)
    request_id = response.headers[REQUEST_ID_HEADER]
    assert any(f"request_id={request_id}" in line for line in caplog.messages)


async def test_the_request_log_line_has_fields_and_never_the_path_asked_for(
    client: httpx.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    logging.getLogger("src.request").disabled = False
    with caplog.at_level(logging.INFO, logger="src.request"):
        await client.get(f"{settings.API_V1_STR}/no-such/typed-text?token=abc")
    [record] = [r for r in caplog.records if r.name == "src.request"]
    assert record.__dict__["method"] == "GET"
    assert record.__dict__["route_template"] == "unmatched"
    assert record.__dict__["status"] == 404
    assert record.__dict__["duration_ms"] >= 0
    assert "typed-text" not in record.getMessage()
    assert "abc" not in str(record.__dict__.get("route_template"))


async def test_the_id_does_not_leak_into_the_next_request(
    client: httpx.AsyncClient,
) -> None:
    await client.get(HEALTH)
    assert current_request_id() is None


def test_resolve_request_id_accepts_only_plain_tokens() -> None:
    assert resolve_request_id("abcd1234") == "abcd1234"
    assert resolve_request_id(None) != resolve_request_id(None)
    assert resolve_request_id("bad id!") != "bad id!"
    for hostile in ("ünïcode-ünïcode", "line\nbreak-123456", "a" * 65, ""):
        assert resolve_request_id(hostile) != hostile


def test_log_filter_attaches_the_bound_id_or_a_dash() -> None:
    record = logging.LogRecord("t", logging.INFO, __file__, 1, "msg", None, None)
    RequestIdFilter().filter(record)
    assert record.__dict__["request_id"] == "-"
    token = bind_request_id("req-12345678")
    try:
        RequestIdFilter().filter(record)
        assert record.__dict__["request_id"] == "req-12345678"
    finally:
        reset_request_id(token)


def test_sentry_scrubber_keeps_the_request_id_tag_but_no_other_identifiers() -> None:
    event = scrub_sentry_event(
        {"tags": {"request_id": "req-12345678", "email": "a@b.c", "area": "cap"}}, {}
    )
    assert event["tags"] == {"request_id": "req-12345678", "area": "cap"}


async def test_client_error_responses_carry_the_id(client: httpx.AsyncClient) -> None:
    response = await client.get(f"{settings.API_V1_STR}/no-such-route")
    assert response.status_code == 404
    assert len(response.headers[REQUEST_ID_HEADER]) == 32


async def test_unhandled_server_errors_carry_the_id() -> None:
    # Same middleware and handler wiring as the real app, with a route that crashes.
    probe = FastAPI()
    probe.add_exception_handler(Exception, unhandled_exception_handler)

    @probe.get("/boom")
    async def boom() -> None:
        raise RuntimeError("secret detail")

    probe.add_middleware(RequestLoggingMiddleware)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=probe, raise_app_exceptions=False),
        base_url="http://test",
    ) as http:
        response = await http.get("/boom", headers={REQUEST_ID_HEADER: "web-4f9a2c71"})
    assert response.status_code == 500
    assert response.headers[REQUEST_ID_HEADER] == "web-4f9a2c71"
    assert "secret detail" not in response.text


async def test_the_log_line_records_the_real_status(
    client: httpx.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    logging.getLogger("src.request").disabled = False
    with caplog.at_level(logging.INFO, logger="src.request"):
        await client.get(f"{settings.API_V1_STR}/no-such-route")
    assert any("status=404" in line for line in caplog.messages)


async def test_streamed_responses_carry_the_id_and_are_not_buffered() -> None:
    probe = FastAPI()
    seen_ids: list[str | None] = []

    async def chunks() -> AsyncIterator[bytes]:
        # The bound ID is visible inside the streaming body, too.
        seen_ids.append(current_request_id())
        yield b"a"
        yield b"b"

    @probe.get("/stream")
    async def stream() -> StreamingResponse:
        return StreamingResponse(chunks())

    probe.add_middleware(RequestLoggingMiddleware)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=probe), base_url="http://test"
    ) as http:
        response = await http.get(
            "/stream", headers={REQUEST_ID_HEADER: "web-4f9a2c71"}
        )
    assert response.text == "ab"
    assert response.headers[REQUEST_ID_HEADER] == "web-4f9a2c71"
    assert seen_ids == ["web-4f9a2c71"]


def _http_scope() -> Scope:
    return {"type": "http", "method": "GET", "path": "/raw", "headers": []}


async def _no_body() -> Message:
    return {"type": "http.request", "body": b"", "more_body": False}


async def test_the_start_message_is_sent_before_the_body_finishes() -> None:
    started = asyncio.Event()
    sent: list[Message] = []

    async def slow_app(_scope: Scope, _receive: Receive, send: Send) -> None:
        await send({"type": "http.response.start", "status": 200, "headers": []})
        # A buffering middleware would hold the start message, so this times out.
        await asyncio.wait_for(started.wait(), timeout=2)
        await send({"type": "http.response.body", "body": b"done"})

    async def record(message: Message) -> None:
        sent.append(message)
        if message["type"] == "http.response.start":
            started.set()

    await RequestLoggingMiddleware(slow_app)(_http_scope(), _no_body, record)
    assert [message["type"] for message in sent] == [
        "http.response.start",
        "http.response.body",
    ]


async def test_a_start_message_without_headers_still_gets_the_id() -> None:
    sent: list[Message] = []

    async def bare_app(_scope: Scope, _receive: Receive, send: Send) -> None:
        # ASGI allows a start message with no "headers" key.
        await send({"type": "http.response.start", "status": 204})
        await send({"type": "http.response.body", "body": b""})

    async def record(message: Message) -> None:
        sent.append(message)

    await RequestLoggingMiddleware(bare_app)(_http_scope(), _no_body, record)
    names = [name for name, _value in sent[0]["headers"]]
    assert REQUEST_ID_HEADER.lower().encode() in names
