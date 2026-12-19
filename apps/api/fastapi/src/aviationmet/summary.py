"""Public aerodrome weather and its optional AI summary (TGPY).

What exists today and what this adds: GMS issues TAFs in ``service_taf`` and METARs
reach the observation store of ``wxproducts``, which offers them through the
``src.aerodrome_reports`` lookup. This module reads both (no new fetch) and, only when
switched on, asks the model for a plain-language summary. It is generated on a read
and not by the worker: observations reach the store from outside the API, and a TAF
issue publishes no event, so no hook exists to start it; a read of a new report pair
makes the one call and the cache serves everyone after.

Off unless BOTH the flag ``aviationmet-plain-summary`` is on and ``ANTHROPIC_API_KEY``
is set. Cost control, in order: cache by sha256 of the normalised reports, one holder of
a Redis lock per report pair (a traffic spike makes one call), a daily cap on calls,
and a short "no summary" memory for a pair that was refused or failed a check.
"""

import asyncio
import logging
from datetime import UTC, datetime

from sqlalchemy.ext.asyncio import AsyncSession

from src import aerodrome_reports
from src.db_io import end_transaction
from src.feature_flags import keys as flag_keys
from src.feature_flags import service as flag_service
from src.utils.datetime import utc_now

from . import service_taf, summary_check, summary_client, summary_store
from .config import aviationmet_settings
from .schemas_summary import (
    AerodromeReportPublic,
    AerodromeWeatherPublic,
    PlainSummary,
)

logger = logging.getLogger(__name__)

AERODROME = "TGPY"
#: A METAR is current for as long as the lookup window looks back (90 minutes).
METAR_VALID = aerodrome_reports.BEFORE
#: How long a caller that lost the lock waits for the holder's answer before giving up
#: (more than the client's timeout with retries is pointless: the lock expires).
WAIT_SECONDS = 30.0
POLL_SECONDS = 0.25


async def public_weather(
    session: AsyncSession, *, now: datetime | None = None
) -> AerodromeWeatherPublic:
    """The current reports of TGPY and, when allowed, their summary. Naive UTC times."""
    now = now or utc_now()
    taf = await _current_taf(session, now)
    metar = await _current_metar(now)
    summary = await summarise(session, taf=taf, metar=metar, now=now)
    return AerodromeWeatherPublic(
        aerodrome=AERODROME, metar=metar, taf=taf, summary=summary
    )


async def _current_taf(
    session: AsyncSession, now: datetime
) -> AerodromeReportPublic | None:
    rows = await service_taf.latest_issued_for_gmspro(session, aerodrome=AERODROME)
    for taf in rows:
        if taf.issued_at is not None and taf.valid_to > now:
            return AerodromeReportPublic(
                text=service_taf.text_of(taf),
                reported_at=taf.issued_at,
                valid_until=taf.valid_to,
            )
    return None


async def _current_metar(now: datetime) -> AerodromeReportPublic | None:
    report = await aerodrome_reports.nearest(AERODROME, now)
    if report is None or report.observed_at + METAR_VALID <= now:
        return None
    return AerodromeReportPublic(
        text=report.text,
        reported_at=report.observed_at,
        valid_until=report.observed_at + METAR_VALID,
    )


async def summarise(
    session: AsyncSession,
    *,
    taf: AerodromeReportPublic | None,
    metar: AerodromeReportPublic | None,
    now: datetime | None = None,
) -> PlainSummary | None:
    """The summary of two current reports, or ``None``: never an error, never a stale one."""
    api_key = aviationmet_settings.ANTHROPIC_API_KEY.get_secret_value()
    if not api_key:
        return None
    if not await flag_service.is_enabled(session, flag_keys.AVIATIONMET_PLAIN_SUMMARY):
        return None
    now = now or utc_now()
    # Never a summary of an expired report, and both are needed to write one.
    if taf is None or metar is None or min(taf.valid_until, metar.valid_until) <= now:
        return None
    # The model call below must not run inside an open transaction (#2596).
    await end_transaction(session)
    digest = summary_check.fingerprint(taf.text, metar.text)
    ttl = min(
        summary_store.SUMMARY_TTL_SECONDS,
        int((min(taf.valid_until, metar.valid_until) - now).total_seconds()),
    )
    try:
        return await _cached_or_generate(
            digest, api_key=api_key, taf=taf.text, metar=metar.text, ttl=ttl
        )
    except summary_store.StoreUnavailableError:
        # Without the counters the spend cannot be bounded, so no call is made.
        logger.warning(
            "aviationmet summary skipped: cache unavailable",
            extra={"area": "aviationmet"},
        )
        return None


async def _cached_or_generate(
    digest: str, *, api_key: str, taf: str, metar: str, ttl: int
) -> PlainSummary | None:
    state, cached = await summary_store.load(digest)
    if state != "miss":
        return cached
    token = await summary_store.acquire_lock(digest)
    if token is None:
        return await _wait_for_holder(digest)
    try:
        # The holder before us may have finished between our read and our lock.
        state, cached = await summary_store.load(digest)
        if state != "miss":
            return cached
        cap = aviationmet_settings.AVIATIONMET_SUMMARY_DAILY_CALL_CAP
        if not await summary_store.reserve_call(cap):
            logger.warning(
                "aviationmet summary daily call cap reached",
                extra={"area": "aviationmet"},
            )
            # A short memory, so waiting callers and the next reads stop at once.
            await summary_store.save(
                digest, None, ttl=min(ttl, summary_store.ERROR_TTL_SECONDS)
            )
            return None
        return await _call_and_store(
            digest, api_key=api_key, taf=taf, metar=metar, ttl=ttl
        )
    finally:
        await summary_store.release_lock(digest, token)


async def _call_and_store(
    digest: str, *, api_key: str, taf: str, metar: str, ttl: int
) -> PlainSummary | None:
    result = await summary_client.generate(api_key=api_key, taf=taf, metar=metar)
    if result.text is None:
        wait = (
            summary_store.ERROR_TTL_SECONDS
            if result.transient
            else summary_store.REJECTED_TTL_SECONDS
        )
        await summary_store.save(digest, None, ttl=min(ttl, wait))
        return None
    reason = summary_check.rejection_reason(result.text, taf=taf, metar=metar)
    if reason is not None:
        logger.warning(
            "aviationmet summary rejected: %s",
            reason,
            extra={"area": "aviationmet", "error_type": "rejected"},
        )
        await summary_store.save(
            digest, None, ttl=min(ttl, summary_store.REJECTED_TTL_SECONDS)
        )
        return None
    summary = PlainSummary(
        **result.text.model_dump(),
        generated_at=datetime.now(UTC).replace(microsecond=0),
    )
    await summary_store.save(digest, summary, ttl=ttl)
    return summary


async def _wait_for_holder(digest: str) -> PlainSummary | None:
    """Another request is making the call: wait for its answer, never make a second."""
    deadline = asyncio.get_running_loop().time() + WAIT_SECONDS
    while asyncio.get_running_loop().time() < deadline:
        await asyncio.sleep(POLL_SECONDS)
        state, cached = await summary_store.load(digest)
        if state != "miss":
            return cached
    return None
