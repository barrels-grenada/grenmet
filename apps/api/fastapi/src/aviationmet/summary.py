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

import logging
from datetime import UTC, datetime

from sqlalchemy.ext.asyncio import AsyncSession

from src import aerodrome_reports
from src.feature_flags import keys as flag_keys
from src.feature_flags import service as flag_service
from src.utils.datetime import utc_now

from . import service_taf, summary_check, summary_client, summary_store
from .config import aviationmet_settings
from .schemas_summary import (
    AerodromeReportPublic,
    AerodromeWeatherPublic,
    PlainSummary,
    SummaryStatus,
)

logger = logging.getLogger(__name__)

AERODROME = "TGPY"
#: A METAR is current for as long as the lookup window looks back (90 minutes).
METAR_VALID = aerodrome_reports.BEFORE
#: Requests the worker job writes per run.
JOBS_PER_RUN = 3


async def public_weather(
    session: AsyncSession, *, now: datetime | None = None
) -> AerodromeWeatherPublic:
    """The current reports of TGPY and, when allowed, their summary. Naive UTC times."""
    now = now or utc_now()
    taf = await _current_taf(session, now)
    latest = await aerodrome_reports.latest(AERODROME, now)
    metar = _current_metar(latest.report, now)
    status, summary = await request_summary(session, taf=taf, metar=metar, now=now)
    return AerodromeWeatherPublic(
        aerodrome=AERODROME,
        metar=metar,
        last_metar_at=_last_time(latest) if metar is None else None,
        metar_readable=latest.readable,
        as_of=now,
        taf=taf,
        summary_status=status,
        summary=summary,
    )


async def _current_taf(
    session: AsyncSession, now: datetime
) -> AerodromeReportPublic | None:
    rows = await service_taf.in_force_for_gmspro(session, aerodrome=AERODROME)
    for taf in rows:
        if taf.issued_at is not None and taf.valid_to > now:
            return AerodromeReportPublic(
                text=service_taf.text_of(taf),
                reported_at=taf.issued_at,
                valid_until=taf.valid_to,
            )
    return None


def _last_time(latest: aerodrome_reports.Latest) -> datetime | None:
    # A report at the edge of the window can have stopped being current.
    return latest.report.observed_at if latest.report else latest.last_observed_at


def _current_metar(
    report: aerodrome_reports.AerodromeReport | None, now: datetime
) -> AerodromeReportPublic | None:
    if report is None or report.observed_at + METAR_VALID <= now:
        return None
    return AerodromeReportPublic(
        text=report.text,
        reported_at=report.observed_at,
        valid_until=report.observed_at + METAR_VALID,
    )


def _key() -> str:
    return aviationmet_settings.AVIATIONMET_ANTHROPIC_API_KEY.get_secret_value()


async def request_summary(
    session: AsyncSession,
    *,
    taf: AerodromeReportPublic | None,
    metar: AerodromeReportPublic | None,
    now: datetime | None = None,
) -> tuple[SummaryStatus, PlainSummary | None]:
    """What the page may show now. Never calls the model and never raises.

    A stored summary is returned at once. A report pair with none is queued for the
    worker (``generate_queued``) and the answer is ``pending``: the reports are
    never held back for the model. Never a summary of a missing or expired report."""
    try:
        return await _request(session, taf=taf, metar=metar, now=now)
    except summary_store.StoreUnavailableError:
        # Without the counters the spend cannot be bounded, so nothing is queued.
        logger.warning(
            "aviationmet summary skipped: cache unavailable",
            extra={"area": "aviationmet"},
        )
    except Exception as exc:
        # The reports must always be served: any other fault means no summary.
        logger.error(
            "aviationmet summary request failed",
            extra={"area": "aviationmet", "error_type": type(exc).__name__},
        )
    return SummaryStatus.OFF, None


async def _request(
    session: AsyncSession,
    *,
    taf: AerodromeReportPublic | None,
    metar: AerodromeReportPublic | None,
    now: datetime | None,
) -> tuple[SummaryStatus, PlainSummary | None]:
    if not _key():
        return SummaryStatus.OFF, None
    if not await flag_service.is_enabled(session, flag_keys.AVIATIONMET_PLAIN_SUMMARY):
        return SummaryStatus.OFF, None
    now = now or utc_now()
    if taf is None or metar is None or min(taf.valid_until, metar.valid_until) <= now:
        return SummaryStatus.OFF, None
    digest = summary_check.fingerprint(taf.text, metar.text)
    state, cached = await summary_store.load(digest)
    if state == "hit":
        return SummaryStatus.READY, cached
    if state == "none":
        return SummaryStatus.UNAVAILABLE, None
    expires = min(taf.valid_until, metar.valid_until)
    await summary_store.queue(
        digest,
        {
            "taf": taf.text,
            "metar": metar.text,
            "expires_at": expires.isoformat(),
            "taf_ends": taf.valid_until.isoformat(),
        },
    )
    return SummaryStatus.PENDING, None


async def generate_queued(session: AsyncSession) -> int:
    """Worker job body: write the summaries of queued report pairs. Returns calls tried.

    Behind the same switches as the request: flag and key re-checked here, then the
    lock, the cache, the daily cap."""
    if not _key() or not await flag_service.is_enabled(
        session, flag_keys.AVIATIONMET_PLAIN_SUMMARY
    ):
        # Off now: drop what was queued while it was on; nothing is billed.
        while await summary_store.take() is not None:
            pass
        return 0
    tried = 0
    for _ in range(JOBS_PER_RUN):
        queued = await summary_store.take()
        if queued is None:
            break
        digest, request = queued
        try:
            expires = datetime.fromisoformat(request["expires_at"])
            ttl = min(
                summary_store.SUMMARY_TTL_SECONDS,
                int((expires - utc_now()).total_seconds()),
            )
            if ttl <= 0:
                continue  # the report has expired meanwhile: nothing to write
            # Missing from what an older release queued.
            ends = request.get("taf_ends")
            if await _generate(
                digest,
                api_key=_key(),
                taf=request["taf"],
                metar=request["metar"],
                taf_ends=datetime.fromisoformat(ends) if ends else None,
                ttl=ttl,
            ):
                tried += 1
        except summary_store.StoreUnavailableError:
            break
    return tried


async def _generate(
    digest: str,
    *,
    api_key: str,
    taf: str,
    metar: str,
    taf_ends: datetime | None,
    ttl: int,
) -> bool:
    """One report pair, once: ``True`` when a billed attempt was made. Never raises
    for a provider problem. A caller that does not get the lock leaves it to the holder."""
    state, _ = await summary_store.load(digest)
    if state != "miss":
        return False
    token = await summary_store.acquire_lock(digest)
    if token is None:
        return False
    try:
        # The holder before us may have finished between our read and our lock.
        state, _ = await summary_store.load(digest)
        if state != "miss":
            return False
        cap = aviationmet_settings.AVIATIONMET_SUMMARY_DAILY_CALL_CAP
        if not await summary_store.reserve_call(cap):
            logger.warning(
                "aviationmet summary daily call cap reached",
                extra={"area": "aviationmet"},
            )
            # A short memory, so the next reads stop at once.
            await summary_store.save(
                digest, None, ttl=min(ttl, summary_store.ERROR_TTL_SECONDS)
            )
            return False
        await _call_and_store(
            digest, api_key=api_key, taf=taf, metar=metar, taf_ends=taf_ends, ttl=ttl
        )
        return True
    finally:
        await summary_store.release_lock(digest, token)


async def _call_and_store(
    digest: str,
    *,
    api_key: str,
    taf: str,
    metar: str,
    taf_ends: datetime | None,
    ttl: int,
) -> None:
    result = await summary_client.generate(api_key=api_key, taf=taf, metar=metar)
    if result.text is None:
        wait = (
            summary_store.ERROR_TTL_SECONDS
            if result.transient
            else summary_store.REJECTED_TTL_SECONDS
        )
        await summary_store.save(digest, None, ttl=min(ttl, wait))
        return
    reason = summary_check.rejection_reason(
        result.text, taf=taf, metar=metar, taf_ends=taf_ends
    )
    if reason is not None:
        logger.warning(
            "aviationmet summary rejected: %s",
            reason,
            extra={"area": "aviationmet", "error_type": "rejected"},
        )
        await summary_store.save(
            digest, None, ttl=min(ttl, summary_store.REJECTED_TTL_SECONDS)
        )
        return
    summary = PlainSummary(
        **result.text.model_dump(),
        generated_at=datetime.now(UTC).replace(microsecond=0),
    )
    await summary_store.save(digest, summary, ttl=ttl)
