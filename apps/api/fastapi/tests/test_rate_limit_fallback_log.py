"""The fallback warning says which error lost the store."""

import logging

import pytest
from redis.exceptions import TimeoutError as RedisTimeoutError
from slowapi import Limiter
from starlette.requests import Request

from src import rate_limit


def _request() -> Request:
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/x",
            "headers": [],
            "client": ("203.0.113.7", 1234),
            "app": type("App", (), {"state": type("State", (), {})()})(),
        }
    )


async def _endpoint() -> None:
    """A handler with no limit of its own."""


def test_fallback_warning_names_the_error_class(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    limiter = rate_limit.AsyncSafeLimiter(
        key_func=rate_limit.visitor_address,
        application_limits=["5/minute"],
        in_memory_fallback_enabled=True,
        swallow_errors=True,
    )
    assert isinstance(limiter, Limiter)

    def fail(*_args: object, **_kwargs: object) -> bool:
        raise RedisTimeoutError("Timeout reading from redis:6379")

    monkeypatch.setattr(limiter.limiter, "hit", fail)
    with caplog.at_level(logging.WARNING, logger="slowapi"):
        limiter._check_request_limit(_request(), _endpoint, True)

    [record] = [
        r for r in caplog.records if r.getMessage().startswith("Rate limit storage")
    ]
    assert getattr(record, "error_type", None) == "TimeoutError"
    assert "6379" not in record.getMessage()


def test_swallowed_store_error_leaves_the_header_value_set(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Another request marks the store dead while this one is still asking it."""
    limiter = rate_limit.AsyncSafeLimiter(
        key_func=rate_limit.visitor_address,
        application_limits=["5/minute"],
        in_memory_fallback_enabled=True,
        swallow_errors=True,
    )

    def fail(*_args: object, **_kwargs: object) -> bool:
        limiter._storage_dead = True
        raise RedisTimeoutError("Timeout reading from redis")

    monkeypatch.setattr(limiter.limiter, "hit", fail)
    request = _request()
    limiter._check_request_limit(request, _endpoint, True)

    assert request.state.view_rate_limit is None
