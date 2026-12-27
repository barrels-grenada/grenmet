"""Redis response cache for CAP public feeds.

Reuses the existing Redis (redis_config.REDIS_URL). When REDIS_URL is unset the
helpers are transparent no-ops (so dev/tests behave exactly as before). Replaces
capcomposer's wagtail-cache.
"""

from __future__ import annotations

import json
import logging
import time
from collections.abc import Awaitable, Callable
from functools import partial
from typing import Any
from uuid import uuid4

from redis.asyncio import Redis

from src.redis_config import REQUEST_REDIS_TIMEOUT_SECONDS, redis_config

logger = logging.getLogger(__name__)

_client: Redis | None = None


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


async def cached_json(
    key: str, ttl: int, producer: Callable[[], Awaitable[Any]]
) -> Any:
    """Get-or-set a JSON-serialisable value. Falls back to producer if no Redis."""
    read = partial(_as_json, producer)
    text = await cached_text(key, ttl, read)
    try:
        return json.loads(text)
    except ValueError:
        logger.warning("cache holds no JSON", extra={"key": key}, exc_info=True)
        return json.loads(await read())


async def _as_json(producer: Callable[[], Awaitable[Any]]) -> str:
    return json.dumps(await producer(), default=str)


async def cached_text(
    key: str, ttl: int, producer: Callable[[], Awaitable[str]]
) -> str:
    """Get-or-set a raw string (e.g. XML/RSS body).

    ``ttl`` counts from the start of the read, so a slow one is not kept longer. The
    answer is stored under the generation seen before the read: `invalidate` starts a
    new one, so an answer that was being read meanwhile is never served afterwards.
    """
    client = _get_client()
    if client is None:
        return await producer()
    ends_at = time.time() + ttl
    kept_as: str | None = None
    try:
        generation = await client.get(_generation_key(key)) or "0"
        kept_as = _kept_key(key, generation)
        hit = await client.get(kept_as)
        if hit is not None:
            return str(hit)
    except Exception:
        logger.warning("cache get failed", extra={"key": key}, exc_info=True)
    value = await producer()
    if kept_as is None or time.time() >= ends_at:
        return value
    try:
        # A fixed moment, so a write that arrives late doesn't get the full time again.
        await client.set(kept_as, value, pxat=int(ends_at * 1000))
    except Exception:
        logger.warning("cache set failed", extra={"key": key}, exc_info=True)
    return value


async def invalidate(*keys: str) -> None:
    """Drop what is kept, and what is being read now (no-op without Redis).

    Call after the commit of a publish or cancel.
    """
    client = _get_client()
    if client is None or not keys:
        return
    # Not a count: that would start again once the mark is gone, and meet an old answer.
    generation = uuid4().hex
    try:
        async with client.pipeline(transaction=True) as pipe:
            for key in keys:
                pipe.set(_generation_key(key), generation, ex=GENERATION_SECONDS)
                # The name in the releases before: one may still run beside this one.
                pipe.delete(key)
            await pipe.execute()
    except Exception:
        logger.warning("cache invalidate failed", exc_info=True)


# Names no release before this one used, so during a deploy or a way back neither reads
# the other's answers. The generation stands before the key: an identifier can hold a colon,
# so behind the key it could read as part of another warning's name. Count the version
# up when a kept answer changes its form.
_KEYS = "cap:v2"


def _kept_key(key: str, generation: str) -> str:
    return f"{_KEYS}:{generation}:{key}"


def _generation_key(key: str) -> str:
    return f"{_KEYS}:generation:{key}"


# Far longer than any answer is read and kept, so no old generation comes back.
GENERATION_SECONDS = 86_400

# How long the server keeps a public answer. Publish and cancel drop it at once; the
# time covers a warning that ends by time alone and a failed invalidation
# (src/cap/edge_cache.py).
PUBLIC_FEED_TTL_SECONDS = 5

# Stable keys for the public feeds.
PUBLIC_LATEST_ACTIVE = "cap:public:latest-active"
PUBLIC_GEOJSON = "cap:public:geojson"
PUBLIC_RSS = "cap:public:rss"
# The public warnings page (GET /api/cap/warnings).
PUBLIC_WARNINGS = "cap:public:warnings"
PUBLIC_ALERTS = "cap:public:alerts"
PUBLIC_PAST = "cap:public:past"


def public_xml_key(identifier: str) -> str:
    return f"cap:public:xml:{identifier}"


def public_alert_key(identifier: str) -> str:
    return f"cap:public:alert:{identifier}"


def one_warning_keys(*identifiers: str) -> tuple[str, ...]:
    """Every answer that is about one of these warnings alone, for `invalidate`."""
    return tuple(
        key(identifier)
        for identifier in identifiers
        for key in (public_xml_key, public_alert_key)
    )


PUBLIC_FEED_KEYS = (
    PUBLIC_LATEST_ACTIVE,
    PUBLIC_GEOJSON,
    PUBLIC_RSS,
    PUBLIC_WARNINGS,
    PUBLIC_ALERTS,
    PUBLIC_PAST,
)
