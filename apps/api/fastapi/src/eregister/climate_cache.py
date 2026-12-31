"""Shared cache of the yearly climate values (#992).

Every public request wants the values of all years, so they are calculated once
and kept for ``TTL_SECONDS``: in Redis for all API processes, or in this process
when Redis is unset or not answering. One calculation runs at a time: a shared
task in the process, and a Redis lock across processes. No request waits longer
than ``WAIT_SECONDS``; the calculation goes on for the next one. A failure is
remembered for ``FAILURE_TTL_SECONDS``. A reading accepted or corrected shows in
the yearly values when the entry expires.
"""

import asyncio
import json
import logging
import time
import uuid
from collections.abc import Awaitable, Callable

from redis.asyncio import Redis

from src.redis_config import REQUEST_REDIS_TIMEOUT_SECONDS, redis_config

from .schemas import ClimateIndicesRecordYear

logger = logging.getLogger(__name__)

TTL_SECONDS = 900
FAILURE_TTL_SECONDS = 15
# The public site gives the API 5 s, and the asked year is calculated as well.
WAIT_SECONDS = 2.5
REQUEST_SECONDS = 4.5
BUILD_TIMEOUT_SECONDS = 25
LOCK_TTL_SECONDS = 30
POLL_SECONDS = 0.1
# v2 (#3041): values cached before approval counted hand-keyed drafts.
KEY = "grenmet:eregister:climate:years:v2"
LOCK_KEY = f"{KEY}:lock"
FAILED_KEY = f"{KEY}:failed"

Years = list[ClimateIndicesRecordYear]


class YearsUnavailableError(Exception):
    """The yearly values cannot be given now."""


_client: Redis | None = None
_task: asyncio.Task[Years] | None = None
_local: tuple[float, Years] | None = None
_failed_until = 0.0
_register_down_until = 0.0


def register_down() -> bool:
    """Whether a request just found the register giving neither answer."""
    return time.monotonic() < _register_down_until


def remember_register_down() -> None:
    global _register_down_until
    _register_down_until = time.monotonic() + FAILURE_TTL_SECONDS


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


async def _failed(client: Redis | None) -> bool:
    if time.monotonic() < _failed_until:
        return True
    if client is None:
        return False
    try:
        return await client.get(FAILED_KEY) is not None
    except Exception as exc:
        _warn("climate cache read failed", exc)
        return False


async def _claim(client: Redis, token: str) -> bool:
    try:
        return bool(await client.set(LOCK_KEY, token, nx=True, ex=LOCK_TTL_SECONDS))
    except Exception as exc:
        _warn("climate cache lock failed", exc)
        return True


async def _release(client: Redis, token: str) -> None:
    try:
        # Only our own lock: it may have expired and been taken by another process.
        if await client.get(LOCK_KEY) == token:
            await client.delete(LOCK_KEY)
    except Exception as exc:
        _warn("climate cache lock release failed", exc)


async def _remember_failure(client: Redis | None) -> None:
    global _failed_until
    _failed_until = time.monotonic() + FAILURE_TTL_SECONDS
    if client is None:
        return
    try:
        await client.set(FAILED_KEY, "1", ex=FAILURE_TTL_SECONDS)
    except Exception as exc:
        _warn("climate cache write failed", exc)


async def _store(client: Redis | None, years: Years) -> None:
    global _local
    _local = (time.monotonic() + TTL_SECONDS, years)
    if client is None:
        return
    payload = json.dumps([row.model_dump(mode="json") for row in years])
    try:
        await client.set(KEY, payload, ex=TTL_SECONDS)
    except Exception as exc:
        _warn("climate cache write failed", exc)


async def _refresh(
    client: Redis | None, build: Callable[[], Awaitable[Years]]
) -> Years:
    token = uuid.uuid4().hex
    held = False
    try:
        async with asyncio.timeout(BUILD_TIMEOUT_SECONDS):
            while client is not None and not held:
                held = await _claim(client, token)
                if held:
                    break
                # Another process is calculating: take its result or its failure.
                await asyncio.sleep(POLL_SECONDS)
                if (years := await _load(client)) is not None:
                    return years
                if await _failed(client):
                    raise YearsUnavailableError
            years = await build()
            await _store(client, years)
            return years
    except YearsUnavailableError:
        raise
    except Exception as exc:
        _warn("climate yearly calculation failed", exc)
        await _remember_failure(client)
        raise
    finally:
        if client is not None and held:
            await _release(client, token)


def _retrieve(task: asyncio.Task[Years]) -> None:
    # Already logged in _refresh; nobody may be waiting any more.
    if not task.cancelled():
        task.exception()


async def cached_years(build: Callable[[], Awaitable[Years]]) -> Years:
    global _task
    try:
        async with asyncio.timeout(WAIT_SECONDS):
            client = _get_client()
            if (years := await _load(client)) is not None:
                return years
            if await _failed(client):
                raise YearsUnavailableError
            if _task is None or _task.done():
                _task = asyncio.create_task(_refresh(client, build))
                _task.add_done_callback(_retrieve)
            # Shielded: one caller giving up does not stop the calculation.
            return await asyncio.shield(_task)
    except YearsUnavailableError:
        raise
    except Exception as exc:
        raise YearsUnavailableError from exc
