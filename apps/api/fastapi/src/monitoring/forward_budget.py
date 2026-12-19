"""Hourly cap on phone-app error reports forwarded to Sentry (issue #1703 review).

The cap counts across every address, so many addresses with rotating error
classes cannot use up the Sentry quota. It is a fixed hour window in Redis
(`monitoring:client-errors:forwarded:<YYYYMMDDHH>`, two hours to live).

Fail closed, unlike the login lockout: when no Redis is configured, or Redis does
not answer in time, the report is dropped here and the API answers 202, so the app keeps it and retries. The
Sentry quota is the thing being protected, so an unknown count forwards nothing.
Dropped reports are counted best effort in `monitoring:client-errors:dropped:<hour>`.
"""

import logging
from datetime import datetime

from redis.asyncio import Redis
from redis.exceptions import RedisError

from src.redis_config import REQUEST_REDIS_TIMEOUT_SECONDS, redis_config
from src.utils.datetime import utc_now

from .config import monitoring_settings

logger = logging.getLogger(__name__)
_client: Redis | None = None
FORWARDED_KEY = "monitoring:client-errors:forwarded:{hour}"
DROPPED_KEY = "monitoring:client-errors:dropped:{hour}"
KEY_TTL_SECONDS = 2 * 60 * 60


def _redis() -> Redis | None:
    global _client
    if _client is None:
        url = redis_config.REDIS_URL
        if not url:
            return None
        _client = Redis.from_url(
            url,
            socket_timeout=REQUEST_REDIS_TIMEOUT_SECONDS,
            socket_connect_timeout=REQUEST_REDIS_TIMEOUT_SECONDS,
        )
    return _client


def _hour(now: datetime) -> str:
    return f"{now:%Y%m%d%H}"


async def admit(now: datetime | None = None) -> bool:
    """Counts one report and says whether it may be forwarded to Sentry."""
    client = _redis()
    if client is None:
        logger.info(
            "Client error report not forwarded: no shared counter is configured"
        )
        return False
    key = FORWARDED_KEY.format(hour=_hour(now or utc_now()))
    try:
        async with client.pipeline(transaction=True) as pipe:
            pipe.incr(key)
            pipe.expire(key, KEY_TTL_SECONDS)
            count, _ = await pipe.execute()
    except RedisError, OSError, TimeoutError:
        logger.info(
            "Client error report not forwarded: the shared counter did not answer"
        )
        return False
    return int(count) <= monitoring_settings.CLIENT_ERROR_FORWARD_PER_HOUR


async def note_dropped(now: datetime | None = None) -> None:
    """Counts one report kept back from Sentry. Best effort: never raises."""
    client = _redis()
    if client is None:
        return
    key = DROPPED_KEY.format(hour=_hour(now or utc_now()))
    try:
        async with client.pipeline(transaction=True) as pipe:
            pipe.incr(key)
            pipe.expire(key, KEY_TTL_SECONDS)
            await pipe.execute()
    except RedisError, OSError, TimeoutError:
        return
