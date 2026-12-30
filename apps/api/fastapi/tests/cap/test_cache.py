"""CAP response cache (src/cap/cache.py) — no-op without Redis, hit/miss/invalidate."""

import time
from typing import Any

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
    clock = began = time.time()
    monkeypatch.setattr(cache.time, "time", lambda: clock)

    async def slow() -> str:
        nonlocal clock
        clock += 3
        return "x"

    await cache.cached_text("slow", 5, slow)
    # A moment, not a duration: a write that arrives late ends at the same one.
    ends_at = await fake.pexpiretime(cache._kept_key("slow", "0"))
    assert abs(ends_at - (began + 5) * 1000) <= 1
    await cache.cached_text("slower", 2, slow)
    assert not await fake.exists(cache._kept_key("slower", "0"))


async def test_a_late_write_never_comes_back_when_the_generation_is_gone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(cache, "_get_client", lambda: fake)
    clock = time.time()
    monkeypatch.setattr(cache.time, "time", lambda: clock)
    write = fake.set

    async def late(*args: Any, **kwargs: Any) -> Any:
        nonlocal clock
        clock += 6
        return await write(*args, **kwargs)

    monkeypatch.setattr(fake, "set", late)

    async def read_before_the_cancel() -> str:
        await cache.invalidate("k4")
        return "in effect"

    async def cancelled() -> str:
        return "cancelled"

    assert await cache.cached_text("k4", 5, read_before_the_cancel) == "in effect"
    # A day later nobody remembers the generation, so readers start at 0 again.
    await fake.delete(cache._generation_key("k4"))
    assert await cache.cached_text("k4", 5, cancelled) == "cancelled"


async def test_no_answer_comes_back_at_the_change_after_the_generation_is_gone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(cache, "_get_client", lambda: fake)

    async def in_effect() -> str:
        return "in effect"

    async def cancelled() -> str:
        return "cancelled"

    await cache.invalidate("k5")
    assert await cache.cached_text("k5", 5, in_effect) == "in effect"
    # The mark of the first change runs out just before the next one.
    await fake.delete(cache._generation_key("k5"))
    await cache.invalidate("k5")
    assert await cache.cached_text("k5", 5, cancelled) == "cancelled"


@pytest.mark.parametrize("name", ["ABC", "ABC:0", "ABC:generation", "0:ABC"])
async def test_a_release_never_reads_the_answers_of_the_one_before_or_after(
    monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    fake = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(cache, "_get_client", lambda: fake)
    names = {"ABC", "ABC:0", "ABC:generation", "0:ABC", "generation:ABC"}
    # The release before kept each answer under its bare key; so does a way back.
    before = {cache.public_xml_key(other) for other in names}
    for key in before:
        await fake.set(key, "of the release before")

    async def produce() -> str:
        return name

    for _ in range(2):
        assert await cache.cached_text(cache.public_xml_key(name), 5, produce) == name
    for key in before:
        assert await fake.get(key) == "of the release before"
    # A cancellation drops the answer of a release that still runs beside this one.
    await cache.invalidate(cache.public_xml_key(name))
    assert {key for key in before if not await fake.exists(key)} == {
        cache.public_xml_key(name)
    }


async def test_no_identifier_reads_the_answer_of_another(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(cache, "_get_client", lambda: fake)
    names = ("ABC", "ABC:0", "ABC:0:0", "ABC:generation", "0:ABC", "generation:ABC")

    async def read(name: str) -> str:
        async def produce() -> str:
            return name

        return await cache.cached_text(cache.public_xml_key(name), 5, produce)

    for _ in range(2):
        assert [await read(name) for name in names] == list(names)
        await cache.invalidate(cache.public_xml_key("ABC"))


async def test_unreadable_content_is_read_again_from_the_source(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(cache, "_get_client", lambda: fake)
    await fake.set(cache._kept_key("broken", "0"), '{"half": ')

    async def produce() -> dict[str, bool]:
        return {"whole": True}

    assert await cache.cached_json("broken", 5, produce) == {"whole": True}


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
