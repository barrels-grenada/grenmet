"""The workers ride out a short Redis dropout and still stop when it lasts."""

import asyncio
import contextlib
from collections.abc import AsyncGenerator
from dataclasses import replace
from typing import Any
from urllib.parse import urlparse

import pytest
from arq.connections import RedisSettings, create_pool
from arq.worker import Worker, func
from redis.asyncio.retry import Retry
from redis.backoff import NoBackoff
from redis.exceptions import RedisError

from src.nhc.worker import NhcWorkerSettings
from src.redis_config import redis_config
from src.worker import redis_settings
from src.worker.main import WorkerSettings, startup

SETTINGS = [WorkerSettings.redis_settings, NhcWorkerSettings.redis_settings]


class Proxy:
    """A way to Redis that can be cut and restored."""

    def __init__(self) -> None:
        target = urlparse(redis_config.redis_dsn)
        self.target = (target.hostname or "localhost", target.port or 6379)
        self.open: set[asyncio.StreamWriter] = set()
        self.down = False
        self.port = 0

    async def serve(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        if self.down:
            # Take the first words and hang up, so the failure lands while the
            # client is setting the connection up.
            with contextlib.suppress(ConnectionError):
                await reader.read(65536)
            writer.close()
            return
        there_reader, there_writer = await asyncio.open_connection(*self.target)
        self.open |= {writer, there_writer}

        async def copy(
            source: asyncio.StreamReader, sink: asyncio.StreamWriter
        ) -> None:
            with contextlib.suppress(ConnectionError):
                while data := await source.read(65536):
                    sink.write(data)
                    await sink.drain()
            sink.close()

        await asyncio.gather(copy(reader, there_writer), copy(there_reader, writer))

    def cut(self) -> None:
        self.down = True
        for writer in self.open:
            writer.close()
        self.open.clear()

    def restore(self) -> None:
        self.down = False

    def through(self, settings: RedisSettings) -> RedisSettings:
        return replace(settings, host="127.0.0.1", port=self.port)


@pytest.fixture
async def proxy() -> AsyncGenerator[Proxy]:
    value = Proxy()
    server = await asyncio.start_server(value.serve, "127.0.0.1", 0)
    value.port = server.sockets[0].getsockname()[1]
    yield value
    value.cut()
    server.close()


async def _job(_: dict[str, Any]) -> None:
    return None


async def _startup(ctx: dict[str, Any]) -> None:
    redis_settings.keep_connecting(ctx["redis"])


@pytest.mark.parametrize("settings", SETTINGS, ids=["worker", "nhc"])
async def test_the_worker_keeps_running_through_a_short_dropout(
    proxy: Proxy, settings: RedisSettings
) -> None:
    worker = Worker(
        functions=[func(_job, name="dropout_probe")],
        redis_settings=proxy.through(settings),
        queue_name="test:dropout",
        health_check_key="test:dropout:health",
        health_check_interval=0.1,
        poll_delay=0.05,
        handle_signals=False,
        on_startup=_startup,
    )
    running = asyncio.create_task(worker.main())
    try:
        await asyncio.sleep(0.5)  # sleep-ok: let the worker start polling
        proxy.cut()
        await asyncio.sleep(1.5)  # sleep-ok: how long the dropout lasts
        proxy.restore()
        await asyncio.sleep(3)  # sleep-ok: time for the worker to come back, or to end
        if running.done():
            running.result()
        job = await worker.pool.enqueue_job("dropout_probe", _queue_name="test:dropout")
        assert job is not None
        await job.result(timeout=5, poll_delay=0.1)
    finally:
        running.cancel()
        with contextlib.suppress(asyncio.CancelledError, RedisError, OSError):
            await running
        await worker.pool.delete("test:dropout:health", "test:dropout")
        await worker.pool.aclose()


@pytest.mark.parametrize("settings", SETTINGS, ids=["worker", "nhc"])
async def test_a_dropout_that_lasts_still_raises(
    proxy: Proxy, settings: RedisSettings
) -> None:
    assert settings.retry is not None, "no retry, so nothing to run out"
    # The same number of tries as in use, without the pauses.
    quick = Retry(NoBackoff(), settings.retry._retries)
    assert 0 < quick._retries <= 10
    pool = await create_pool(replace(proxy.through(settings), retry=quick))
    try:
        proxy.cut()
        with pytest.raises(RedisError):
            await asyncio.wait_for(pool.ping(), 20)
    finally:
        await pool.aclose()


def test_the_pauses_between_tries_are_long_enough_and_bounded() -> None:
    for settings in SETTINGS:
        retry = settings.retry
        assert retry is not None
        pauses = [retry._backoff.compute(n) for n in range(1, retry._retries + 1)]
        assert pauses == sorted(pauses)
        assert 30 <= sum(pauses) <= 90


async def test_setting_up_a_connection_gives_up_in_the_end(
    proxy: Proxy, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(redis_settings, "OUTAGE_SECONDS", 1)
    settings = replace(proxy.through(SETTINGS[0]), retry=Retry(NoBackoff(), 1))
    pool = await create_pool(settings)
    try:
        redis_settings.keep_connecting(pool)
        proxy.cut()
        with pytest.raises(RedisError):
            await asyncio.wait_for(pool.ping(), 20)
    finally:
        await pool.aclose()


def test_both_workers_set_up_connections_with_retry() -> None:
    assert WorkerSettings.on_startup is startup
    assert NhcWorkerSettings.on_startup is startup


async def _restore_soon(proxy: Proxy) -> None:
    await asyncio.sleep(1.5)  # sleep-ok: how long Redis stays away
    proxy.restore()


@pytest.mark.parametrize("settings", SETTINGS, ids=["worker", "nhc"])
async def test_a_start_while_redis_is_briefly_away_succeeds(
    proxy: Proxy, settings: RedisSettings
) -> None:
    proxy.cut()
    restoring = asyncio.create_task(_restore_soon(proxy))
    pool = await asyncio.wait_for(create_pool(proxy.through(settings)), 20)
    try:
        assert await pool.ping()
    finally:
        await restoring
        await pool.aclose()


async def test_a_connection_that_fails_to_set_up_is_tried_until_it_works(
    proxy: Proxy, caplog: pytest.LogCaptureFixture
) -> None:
    pool = await create_pool(proxy.through(SETTINGS[0]))
    try:
        redis_settings.keep_connecting(pool)
        proxy.cut()
        # No open connection is left, so the next command has to set one up.
        await pool.connection_pool.disconnect()
        restoring = asyncio.create_task(_restore_soon(proxy))
        assert await asyncio.wait_for(pool.ping(), 20)
        await restoring
    finally:
        await pool.aclose()
    warnings = [r for r in caplog.records if r.name == redis_settings.__name__]
    assert len(warnings) == 1, warnings
    assert "127.0.0.1" not in warnings[0].getMessage()


async def test_the_start_of_a_worker_wraps_its_connection(proxy: Proxy) -> None:
    pool = await create_pool(proxy.through(SETTINGS[0]))
    try:
        before = pool.connection_pool.get_connection
        await startup({"redis": pool})
        assert pool.connection_pool.get_connection is not before
    finally:
        await pool.aclose()
