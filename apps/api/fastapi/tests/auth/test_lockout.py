"""Login lockout tests (fakeredis — no live Redis, no DB)."""

from typing import cast

import pytest
from fakeredis import FakeAsyncRedis

from src.auth.lockout import LoginLockout


def _lockout(client: FakeAsyncRedis, max_attempts: int = 3) -> LoginLockout:
    return LoginLockout(
        redis_url=None,
        max_attempts=max_attempts,
        lockout_seconds=900,
        window_seconds=900,
        client=client,
    )


async def test_disabled_when_no_redis() -> None:
    lo = LoginLockout(
        redis_url=None, max_attempts=3, lockout_seconds=900, window_seconds=900
    )
    assert await lo.is_locked("a@b.com") is False
    await lo.record_failure("a@b.com")  # no-op, must not raise
    assert await lo.is_locked("a@b.com") is False


async def test_locks_after_max_attempts() -> None:
    lo = _lockout(FakeAsyncRedis(decode_responses=True), max_attempts=3)
    assert await lo.is_locked("u@x.com") is False
    await lo.record_failure("u@x.com")
    await lo.record_failure("u@x.com")
    assert await lo.is_locked("u@x.com") is False
    await lo.record_failure("u@x.com")  # third failure trips the lock
    assert await lo.is_locked("u@x.com") is True


async def test_reset_clears_lock() -> None:
    lo = _lockout(FakeAsyncRedis(decode_responses=True), max_attempts=2)
    await lo.record_failure("u@x.com")
    await lo.record_failure("u@x.com")
    assert await lo.is_locked("u@x.com") is True
    await lo.reset("u@x.com")
    assert await lo.is_locked("u@x.com") is False


async def test_identifier_is_case_insensitive() -> None:
    lo = _lockout(FakeAsyncRedis(decode_responses=True), max_attempts=1)
    await lo.record_failure("User@X.com")
    assert await lo.is_locked("  user@x.com ") is True


async def test_allow_counts_atomically_under_concurrency() -> None:
    """Concurrent requests cannot all pass a check made before any of them counted."""
    import asyncio

    lo = _lockout(FakeAsyncRedis(decode_responses=True), max_attempts=3)
    results = await asyncio.gather(*(lo.allow("race@x.com") for _ in range(10)))
    assert results.count(True) == 3
    assert results.count(False) == 7


class _BrokenRedis:
    """A store whose every call fails with a message that quotes the key."""

    def __getattr__(self, name: str):
        async def fail(*args: object, **_kwargs: object) -> None:
            raise ConnectionError(f"{name} failed for {args}")

        return fail

    def pipeline(self, **_kwargs: object):
        raise ConnectionError("pipeline failed for login:fail:log.victim@example.test")


async def test_store_failures_never_log_the_address(
    caplog: pytest.LogCaptureFixture,
) -> None:
    address = "log.victim@example.test"
    lo = _lockout(cast(FakeAsyncRedis, _BrokenRedis()), max_attempts=3)

    with caplog.at_level("WARNING"):
        assert await lo.is_locked(address) is False
        assert await lo.record_failure(address) is False
        assert await lo.allow(address) is True
        await lo.reset(address)

    assert sum(r.name == "src.auth.lockout" for r in caplog.records) == 4
    assert address not in caplog.text
    assert all(record.exc_info is None for record in caplog.records)
