"""Shared cache of the yearly climate values (#992).

Every public request wants the values of all years, so they are calculated once
and kept for ``TTL_SECONDS``: in Redis for all API processes, or in this process
when Redis is unset or not answering. One calculation runs at a time: a lock in
the process, and a Redis lock across processes. A reading accepted or corrected
shows in the yearly values when the entry expires.
"""

import asyncio
import json
import logging
import time
from collections.abc import Awaitable, Callable

from redis.asyncio import Redis

from src.redis_config import REQUEST_REDIS_TIMEOUT_SECONDS, redis_config

from .schemas import ClimateIndicesRecordYear

logger = logging.getLogger(__name__)

TTL_SECONDS = 900
KEY = "grenmet:eregister:climate:years:v1"
LOCK_KEY = f"{KEY}:lock"
LOCK_TTL_SECONDS = 30
# How long to wait for another process's result before calculating anyway.
WAIT_STEPS = 20
WAIT_STEP_SECONDS = 0.25

Years = list[ClimateIndicesRecordYear]

_client: Redis | None = None
_lock = asyncio.Lock()
_local: tuple[float, Years] | None = None


def _get_client() -> Redis | None:
    global _client
    if not redis_config.REDIS_URL:
        return None
    if _client is None:
        _client = Redis.from_url(
            redis_config.REDIS_URL,
            decode_responses=True,
            socket_timeout=REQUEST_REDIS_TIMEOUT_SECONDS,
            socket_connect_timeout=REQUEST_REDIS_TIMEOUT_SECONDS,
        )
    return _client


def _warn(message: str, exc: Exception) -> None:
    logger.warning(
        message, extra={"error_type": type(exc).__name__, "area": "eregister"}
    )


def _local_years() -> Years | None:
    if _local is None or _local[0] <= time.monotonic():
        return None
    return _local[1]


async def _load(client: Redis | None) -> Years | None:
    if client is None:
        return _local_years()
    try:
        raw = await client.get(KEY)
        if raw is None:
            return None
        return [ClimateIndicesRecordYear.model_validate(row) for row in json.loads(raw)]
    except Exception as exc:  # a cache fault must not fail the public page
        _warn("climate cache read failed", exc)
        return _local_years()


async def _claim(client: Redis) -> bool:
    try:
        return bool(await client.set(LOCK_KEY, "1", nx=True, ex=LOCK_TTL_SECONDS))
    except Exception as exc:
        _warn("climate cache lock failed", exc)
        return True


async def _store(client: Redis | None, years: Years) -> None:
    global _local
    _local = (time.monotonic() + TTL_SECONDS, years)
    if client is None:
        return
    payload = json.dumps([row.model_dump(mode="json") for row in years])
    try:
        await client.set(KEY, payload, ex=TTL_SECONDS)
        await client.delete(LOCK_KEY)
    except Exception as exc:
        _warn("climate cache write failed", exc)


async def cached_years(build: Callable[[], Awaitable[Years]]) -> Years:
    client = _get_client()
    if (years := await _load(client)) is not None:
        return years
    async with _lock:
        # Another request may have filled it while this one waited.
        if (years := await _load(client)) is not None:
            return years
        if client is not None and not await _claim(client):
            for _ in range(WAIT_STEPS):
                await asyncio.sleep(WAIT_STEP_SECONDS)
                if (years := await _load(client)) is not None:
                    return years
        years = await build()
        await _store(client, years)
        return years
