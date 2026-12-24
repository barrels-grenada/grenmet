"""CAP response cache (src/cap/cache.py) — no-op without Redis, hit/miss/invalidate."""

import pytest
from fakeredis import FakeAsyncRedis

from src.cap import cache


async def test_no_redis_calls_producer_each_time(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(cache, "_get_client", lambda: None)
    calls = 0

    async def produce() -> dict[str, int]:
        nonlocal calls
        calls += 1
        return {"n": calls}

    a = await cache.cached_json("k", 30, produce)
    b = await cache.cached_json("k", 30, produce)
    assert calls == 2
    assert a == {"n": 1}
    assert b == {"n": 2}


async def test_cache_hit_with_redis(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(cache, "_get_client", lambda: fake)
    calls = 0

    async def produce() -> dict[str, int]:
        nonlocal calls
        calls += 1
        return {"n": calls}

    first = await cache.cached_json("k1", 30, produce)
    second = await cache.cached_json("k1", 30, produce)
    assert calls == 1  # second served from cache
    assert first == second == {"n": 1}


async def test_invalidate_forces_recompute(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(cache, "_get_client", lambda: fake)
    calls = 0

    async def produce() -> dict[str, int]:
        nonlocal calls
        calls += 1
        return {"n": calls}

    await cache.cached_json("k2", 30, produce)
    await cache.invalidate("k2")
    await cache.cached_json("k2", 30, produce)
    assert calls == 2


async def test_an_answer_read_during_an_invalidation_is_not_kept(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(cache, "_get_client", lambda: fake)

    async def read_before_the_cancel() -> str:
        # The warning is cancelled while this read is under way.
        await cache.invalidate("k3")
        return "in effect"

    async def cancelled() -> str:
        return "cancelled"

    assert await cache.cached_text("k3", 30, read_before_the_cancel) == "in effect"
    assert await cache.cached_text("k3", 30, cancelled) == "cancelled"


async def test_the_time_counts_from_the_start_of_the_read(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(cache, "_get_client", lambda: fake)
    clock = 100.0
    monkeypatch.setattr(cache.time, "monotonic", lambda: clock)

    async def slow() -> str:
        nonlocal clock
        clock += 3
        return "x"

    await cache.cached_text("slow", 5, slow)
    assert 0 < await fake.pttl("slow:0") <= 2000
    await cache.cached_text("slower", 2, slow)
    assert not await fake.exists("slower:0")


async def test_cached_text_hit(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(cache, "_get_client", lambda: fake)
    calls = 0

    async def produce() -> str:
        nonlocal calls
        calls += 1
        return f"<x>{calls}</x>"

    a = await cache.cached_text("t", 30, produce)
    b = await cache.cached_text("t", 30, produce)
    assert calls == 1
    assert a == b == "<x>1</x>"


async def test_cap_tests_run_with_a_transparent_cache_by_default() -> None:
    # tests/cap/conftest.py keeps every CAP test off the shared Redis, so a
    # stale feed body (a failed invalidation lives up to its TTL)
    # cannot leak between tests. A test needing the cache installs its own fake.
    assert cache._get_client() is None
