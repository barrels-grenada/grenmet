"""Redis side of the plain-language summary: result cache, single-flight lock, daily cap.

Everything that decides whether a billed call may be made lives in Redis so every API
process shares it. Without Redis (``REDIS_URL`` unset) or when it does not answer, the
store reports "unavailable" and the service makes no call: cost can only be bounded
when the counters can be read, so this fails closed (unlike the rate limiter).
"""

import json
import logging
import uuid
from datetime import datetime
from typing import Literal, Protocol, cast

from redis.asyncio import Redis

from src.redis_config import REQUEST_REDIS_TIMEOUT_SECONDS, redis_config
from src.utils.datetime import utc_now

from .schemas_summary import PlainSummary

logger = logging.getLogger(__name__)

PREFIX = "grenmet:aviationmet:summary"
#: A summary lives as long as a report stays current (a TAF is valid 6 to 30 hours).
SUMMARY_TTL_SECONDS = 12 * 3600
#: A report whose summary was refused or failed a check is not asked again for a while.
REJECTED_TTL_SECONDS = 3600
#: A transient provider error (rate limit, timeout) backs off briefly, so a traffic
#: spike during an outage does not retry once per visitor.
ERROR_TTL_SECONDS = 120
#: Longer than the client timeout with its retries cannot be: a crashed holder frees it.
LOCK_TTL_SECONDS = 75
DAY_KEY_TTL_SECONDS = 2 * 24 * 3600

_client: Redis | None = None


class _Transaction(Protocol):
    """``Pipeline.multi`` as typed here: redis-py leaves it unannotated."""

    def multi(self) -> None: ...


class _SetCommands(Protocol):
    """The set commands on the asyncio client: redis-py types them as sync-or-async."""

    async def sadd(self, name: str, *values: str) -> int: ...

    async def spop(self, name: str) -> str | None: ...


class StoreUnavailableError(Exception):
    """Redis is not configured or did not answer."""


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


def _require() -> Redis:
    client = _get_client()
    if client is None:
        raise StoreUnavailableError("REDIS_URL is not set")
    return client


def _summary_key(digest: str) -> str:
    return f"{PREFIX}:result:{digest}"


def _lock_key(digest: str) -> str:
    return f"{PREFIX}:lock:{digest}"


def _day_key(now: datetime) -> str:
    return f"{PREFIX}:calls:{now.strftime('%Y%m%d')}"


#: ``miss``: nothing stored. ``none``: a stored "no summary for this report".
type Cached = tuple[Literal["hit"], PlainSummary] | tuple[Literal["none", "miss"], None]


async def load(digest: str) -> Cached:
    try:
        raw = await _require().get(_summary_key(digest))
    except StoreUnavailableError:
        raise
    except Exception as exc:
        logger.warning(
            "summary cache read failed",
            extra={"error_type": type(exc).__name__, "area": "aviationmet"},
        )
        raise StoreUnavailableError(type(exc).__name__) from exc
    if raw is None:
        return ("miss", None)
    try:
        doc = json.loads(raw)
        if doc["summary"] is None:
            return ("none", None)
        return ("hit", PlainSummary.model_validate(doc["summary"]))
    except ValueError, TypeError, KeyError:
        # A corrupt or old-shaped entry is a miss (ValidationError is a ValueError):
        # it is written again, never a 500.
        logger.warning(
            "summary cache entry unreadable; treated as a miss",
            extra={"area": "aviationmet"},
        )
        return ("miss", None)


async def save(digest: str, summary: PlainSummary | None, *, ttl: int) -> None:
    doc = {"summary": summary.model_dump(mode="json") if summary else None}
    try:
        # Redis refuses an expiry below 1 s; a report about to expire still gets one.
        await _require().set(_summary_key(digest), json.dumps(doc), ex=max(1, ttl))
    except Exception as exc:
        # Not stored means the next reader may call again; the daily cap still bounds it.
        logger.warning(
            "summary cache write failed",
            extra={"error_type": type(exc).__name__, "area": "aviationmet"},
        )


async def acquire_lock(digest: str) -> str | None:
    """A token when this caller is the one to call the model, else ``None``."""
    token = uuid.uuid4().hex
    try:
        got = await _require().set(
            _lock_key(digest), token, nx=True, ex=LOCK_TTL_SECONDS
        )
    except StoreUnavailableError:
        raise
    except Exception as exc:
        raise StoreUnavailableError(type(exc).__name__) from exc
    return token if got else None


async def release_lock(digest: str, token: str) -> None:
    """Delete the lock only if it is still ours (WATCH/MULTI compare-and-delete)."""
    client = _get_client()
    if client is None:
        return
    key = _lock_key(digest)
    try:
        async with client.pipeline(transaction=True) as pipe:
            await pipe.watch(key)
            if await pipe.get(key) == token:
                cast(_Transaction, pipe).multi()
                pipe.delete(key)
                await pipe.execute()
    except Exception:
        # A changed key (WatchError) or Redis trouble: the lock expires by itself.
        logger.debug("summary lock release skipped; it expires by itself")


async def reserve_call(cap: int) -> bool:
    """Count one billed call against today's cap; ``False`` once the cap is spent.

    Counted before the call, so a call that then fails still uses its place: the cap
    bounds spend, not successes."""
    if cap <= 0:
        return False
    key = _day_key(utc_now())
    try:
        client = _require()
        used = await client.incr(key)
        if used == 1:
            await client.expire(key, DAY_KEY_TTL_SECONDS)
    except StoreUnavailableError:
        raise
    except Exception as exc:
        raise StoreUnavailableError(type(exc).__name__) from exc
    return int(used) <= cap


PENDING_SET = f"{PREFIX}:pending"
#: A queued request that nothing took within this time is dropped; the next read asks again.
PENDING_TTL_SECONDS = 600


def _pending_key(digest: str) -> str:
    return f"{PREFIX}:pending:{digest}"


async def queue(digest: str, request: dict[str, str]) -> None:
    """Ask the worker to write the summary of this report pair (idempotent per pair)."""
    client = _require()
    try:
        if await client.set(
            _pending_key(digest),
            json.dumps(request),
            nx=True,
            ex=PENDING_TTL_SECONDS,
        ):
            await cast(_SetCommands, client).sadd(PENDING_SET, digest)
    except Exception as exc:
        raise StoreUnavailableError(type(exc).__name__) from exc


async def take() -> tuple[str, dict[str, str]] | None:
    """The next queued request, removed from the queue; ``None`` when there is none."""
    client = _require()
    try:
        digest = await cast(_SetCommands, client).spop(PENDING_SET)
        if digest is None:
            return None
        raw = await client.getdel(_pending_key(digest))
    except Exception as exc:
        raise StoreUnavailableError(type(exc).__name__) from exc
    if raw is None:
        return None
    try:
        doc = json.loads(raw)
        request = {k: str(doc[k]) for k in ("taf", "metar", "expires_at")}
        # Not in what an older release queued.
        if doc.get("taf_ends"):
            request["taf_ends"] = str(doc["taf_ends"])
        return digest, request
    except ValueError, TypeError, KeyError:
        return None
