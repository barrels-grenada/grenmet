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
from .schemas import ClientErrorApp

logger = logging.getLogger(__name__)
_client: Redis | None = None
FORWARDED_KEY = "monitoring:client-errors:forwarded:{hour}"
DROPPED_KEY = "monitoring:client-errors:dropped:{hour}"
APP_KEY = "monitoring:client-errors:app:{app}:{hour}"
SEEN_KEY = "monitoring:client-errors:seen:{report_id}"
# Longer than the app's 24 h queue life, so a replay is always recognised.
SEEN_TTL_SECONDS = 25 * 60 * 60
# Half of the hourly cap is split evenly as reserved capacity per app; the other
# half (and any rounding) is a pool every app shares. One noisy app, or one bad
# release of it, can use its reserve and the pool, never another app's reserve.
RESERVED_SHARE = 0.5


def reserved_per_app() -> int:
    total = monitoring_settings.CLIENT_ERROR_FORWARD_PER_HOUR
    return int(total * RESERVED_SHARE) // len(ClientErrorApp)


def shared_pool() -> int:
    total = monitoring_settings.CLIENT_ERROR_FORWARD_PER_HOUR
    return total - reserved_per_app() * len(ClientErrorApp)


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


async def admit(now: datetime | None = None, app: ClientErrorApp | None = None) -> bool:
    """Counts one report and says whether it may be forwarded to Sentry.

    A report first uses its app's reserved capacity; past that it draws on the
    shared pool. Without an app only the shared pool is used.
    """
    client = _redis()
    if client is None:
        logger.info(
            "Client error report not forwarded: no shared counter is configured"
        )
        return False
    hour = _hour(now or utc_now())
    try:
        if app is not None:
            app_key = APP_KEY.format(app=app.value, hour=hour)
            async with client.pipeline(transaction=True) as pipe:
                pipe.incr(app_key)
                pipe.expire(app_key, KEY_TTL_SECONDS)
                app_count, _ = await pipe.execute()
            if int(app_count) <= reserved_per_app():
                return True
        key = FORWARDED_KEY.format(hour=hour)
        async with client.pipeline(transaction=True) as pipe:
            pipe.incr(key)
            pipe.expire(key, KEY_TTL_SECONDS)
            count, _ = await pipe.execute()
    except RedisError, OSError, TimeoutError:
        logger.info(
            "Client error report not forwarded: the shared counter did not answer"
        )
        return False
    return int(count) <= shared_pool()


async def already_seen(report_id: str) -> bool:
    """True when this report id was forwarded before. False when unknown or Redis is out."""
    client = _redis()
    if client is None:
        return False
    try:
        return bool(await client.exists(SEEN_KEY.format(report_id=report_id)))
    except RedisError, OSError, TimeoutError:
        return False


async def mark_seen(report_id: str) -> None:
    """Remembers a forwarded report id for the retry window. Best effort: never raises."""
    client = _redis()
    if client is None:
        return
    try:
        await client.set(SEEN_KEY.format(report_id=report_id), "1", ex=SEEN_TTL_SECONDS)
    except RedisError, OSError, TimeoutError:
        return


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
