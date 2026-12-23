"""Advisory METAR cross-check against the Aviation Weather Center (#2424).

Each run compares the observer's METAR (the SYNOP entry's ``metar_text``, or a METAR
row's text) with the AWC report for the same UTC hour, and upserts one row per
station and hour. Results are reviewer hints: they never change an observation, a
state or a send. A fetch that produces no payload is recorded in
``awc_fetch_failure`` and logged at INFO (below the Sentry alert level).

Raw SQL against the register database, like ``store.py``.
"""

import json
import logging
import uuid
from collections.abc import Awaitable
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from redis.exceptions import RedisError
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from . import awc
from .awc import OUTCOME_INTERNAL_ERROR
from .config import awc_settings

logger = logging.getLogger(__name__)

CACHE_KEY = "awc:metar:{station}:{hours}"

# The typed METAR comes from the workbook the checks read, flat or nested, as in
# ``gmspro_router``.
_GMS_TEXTS = text(
    """
    SELECT id, kind, observed_at, raw_tac,
           CASE WHEN jsonb_typeof(b.wb -> 'metar_text') = 'string'
                THEN b.wb ->> 'metar_text' END AS typed
    FROM register_observations
    CROSS JOIN LATERAL (
      SELECT CASE WHEN jsonb_typeof(body -> 'workbook') = 'object'
                  THEN body -> 'workbook' ELSE body END AS wb
    ) b
    WHERE station_id = :station
      AND observed_at >= :start
      AND observed_at < :end
      AND state IN ('draft', 'qc_pending', 'accepted')
    ORDER BY observed_at, (kind = 'SYNOP') DESC, (state = 'accepted') DESC, updated_at DESC
    """
)

_UPSERT = text(
    """
    INSERT INTO awc_crosscheck
      (id, station_icao, hour_at, outcome, source, source_issued_at, fetched_at,
       awc_raw, gms_observation_id, gms_kind, gms_raw, differences)
    VALUES
      (:id, :station, :hour, :outcome, :source, :issued, :fetched,
       :awc_raw, :gms_id, :gms_kind, :gms_raw, CAST(:differences AS jsonb))
    ON CONFLICT (station_icao, hour_at) DO UPDATE SET
      outcome = EXCLUDED.outcome,
      source_issued_at = EXCLUDED.source_issued_at,
      fetched_at = EXCLUDED.fetched_at,
      awc_raw = EXCLUDED.awc_raw,
      gms_observation_id = EXCLUDED.gms_observation_id,
      gms_kind = EXCLUDED.gms_kind,
      gms_raw = EXCLUDED.gms_raw,
      differences = EXCLUDED.differences
    """
)

_FAILURE = text(
    """
    INSERT INTO awc_fetch_failure (id, station_icao, failed_at, outcome, detail)
    VALUES (:id, :station, :failed_at, :outcome, :detail)
    """
)

# Failure rows are diagnostics only; keep a month so the table cannot grow without bound.
FAILURE_RETENTION_DAYS = 30
_PRUNE_FAILURES = text("DELETE FROM awc_fetch_failure WHERE failed_at < :cutoff")


def window(now: datetime, hours: int) -> tuple[datetime, datetime]:
    """From the top of the hour ``hours`` before ``now`` up to ``now`` (UTC)."""
    end = now.astimezone(UTC)
    return end.replace(minute=0, second=0, microsecond=0) - timedelta(hours=hours), end


def _hour(moment: datetime) -> datetime:
    return moment.astimezone(UTC).replace(minute=0, second=0, microsecond=0)


async def _cached(redis: Any, key: str) -> str | None:
    if redis is None:
        return None
    try:
        value = await redis.get(key)
    except RedisError:
        return None
    return value.decode() if isinstance(value, bytes) else value


async def _cache(redis: Any, key: str, payload: str) -> None:
    if redis is None:
        return
    try:
        await redis.set(key, payload, ex=awc_settings.CACHE_SECONDS)
    except RedisError:
        logger.info("AWC cache write skipped", extra={"area": "eregister"})


async def _gms_texts(
    register: AsyncSession, station: str, start: datetime, end: datetime
) -> dict[datetime, dict[str, Any]]:
    """The first observer METAR of each UTC hour (SYNOP entries first, accepted first)."""
    rows = await register.execute(
        _GMS_TEXTS, {"station": station, "start": start, "end": end}
    )
    found: dict[datetime, dict[str, Any]] = {}
    for row in rows.mappings():
        hour = _hour(row["observed_at"])
        if hour in found:
            continue
        if row["kind"] == "SYNOP":
            typed, kind = row["typed"], "SYNOP"
        else:
            typed, kind = row["raw_tac"], row["kind"]
        if typed and typed.strip():
            found[hour] = {"id": row["id"], "kind": kind, "raw": typed}
    return found


async def _record_failure(
    register: AsyncSession, station: str, now: datetime, exc: awc.AwcFetchError
) -> None:
    await register.execute(
        _FAILURE,
        {
            "id": uuid.uuid4(),
            "station": station,
            "failed_at": now,
            "outcome": exc.outcome,
            "detail": exc.detail or None,
        },
    )
    await register.commit()
    logger.info(
        "AWC METAR fetch produced no payload",
        extra={"area": "eregister", "error_type": exc.outcome},
    )


async def _payload_reports(
    register: AsyncSession,
    http: httpx.AsyncClient,
    redis: Any,
    station: str,
    now: datetime,
) -> list[awc.AwcReport] | None:
    hours = awc_settings.HOURS
    key = CACHE_KEY.format(station=station, hours=hours)
    cached = await _cached(redis, key)
    try:
        payload = (
            cached
            if cached is not None
            else await awc.fetch_payload(http, station, hours)
        )
        reports = awc.parse_payload(payload, station)
    except awc.AwcFetchError as exc:
        await _record_failure(register, station, now, exc)
        return None
    if cached is None:
        await _cache(redis, key, payload)
    return reports


async def _check_station(
    register: AsyncSession,
    http: httpx.AsyncClient,
    redis: Any,
    station: str,
    register_station: str,
    now: datetime,
) -> int:
    reports = await _payload_reports(register, http, redis, station, now)
    if reports is None:
        return 0
    start, end = window(now, awc_settings.HOURS)
    gms = await _gms_texts(register, register_station, start, end)
    awc_by_hour = {report.hour: report for report in reports}
    stored = 0
    for hour in sorted(set(awc_by_hour) | set(gms)):
        report = awc_by_hour.get(hour)
        ours = gms.get(hour)
        differences: dict[str, Any] = {}
        if report is None:
            outcome = "missing_awc"
        elif ours is None:
            outcome = "missing_gms"
        else:
            differences = awc.differences(
                awc.elements(ours["raw"]), awc.elements(report.raw)
            )
            outcome = "mismatch" if differences else "match"
        await register.execute(
            _UPSERT,
            {
                "id": uuid.uuid4(),
                "station": station,
                "hour": hour,
                "outcome": outcome,
                "source": awc.SOURCE,
                "issued": report.issued_at if report else None,
                "fetched": now,
                "awc_raw": report.raw if report else None,
                "gms_id": ours["id"] if ours else None,
                "gms_kind": ours["kind"] if ours else None,
                "gms_raw": ours["raw"] if ours else None,
                "differences": json.dumps(differences),
            },
        )
        stored += 1
    await register.commit()
    return stored


async def _rollback(register: AsyncSession) -> None:
    try:
        await register.rollback()
    except Exception:  # the session may already be unusable; nothing more to do
        logger.info("AWC register rollback failed", extra={"area": "eregister"})


async def _quietly(
    check: Awaitable[int], register: AsyncSession, station: str, now: datetime
) -> int:
    """An advisory check never raises: any failure is logged (type name only) and skipped.

    The check runs against untrusted input and a shared database; a failure of any kind
    must not escape the worker job. When the database is usable, a failure row is kept.
    """
    try:
        return await check
    except Exception as exc:
        await _rollback(register)
        error_type = type(exc).__name__
        logger.info(
            "AWC METAR cross-check skipped",
            extra={"area": "eregister", "error_type": error_type, "station": station},
        )
        try:
            await _record_failure(
                register,
                station,
                now,
                awc.AwcFetchError(OUTCOME_INTERNAL_ERROR, error_type),
            )
        except Exception:  # the failure row is best effort
            await _rollback(register)
        return 0


async def _prune_failures(register: AsyncSession, now: datetime) -> None:
    """Drop failure rows older than the retention window (one bounded DELETE)."""
    cutoff = now - timedelta(days=FAILURE_RETENTION_DAYS)
    try:
        await register.execute(_PRUNE_FAILURES, {"cutoff": cutoff})
        await register.commit()
    except Exception:  # pruning is housekeeping; the next run tries again
        await _rollback(register)
        logger.info("AWC failure prune skipped", extra={"area": "eregister"})


async def run(
    *,
    register: AsyncSession,
    redis: Any = None,
    client: httpx.AsyncClient | None = None,
    now: datetime | None = None,
) -> int:
    """Compare every mapped station; return the number of hours stored."""
    if not awc_settings.CROSSCHECK_ENABLED:
        return 0
    moment = (now or datetime.now(UTC)).astimezone(UTC)
    owned = client is None
    http = client or awc.make_client()
    stored = 0
    try:
        for station, register_station in awc.REGISTER_STATION_FOR.items():
            stored += await _quietly(
                _check_station(
                    register, http, redis, station, register_station, moment
                ),
                register,
                station,
                moment,
            )
        await _prune_failures(register, moment)
    finally:
        if owned:
            await http.aclose()
    return stored


_LIST = text(
    """
    SELECT station_icao, hour_at, outcome, source, source_issued_at,
           fetched_at, awc_raw, gms_observation_id, gms_kind, gms_raw, differences
    FROM awc_crosscheck
    WHERE (CAST(:outcome AS text) IS NULL OR outcome = CAST(:outcome AS text))
      AND (CAST(:observed_from AS timestamptz) IS NULL
           OR hour_at >= CAST(:observed_from AS timestamptz))
      AND (CAST(:observed_to AS timestamptz) IS NULL
           OR hour_at < CAST(:observed_to AS timestamptz))
    ORDER BY hour_at DESC, station_icao
    LIMIT :limit OFFSET :offset
    """
)

_COUNT = text(
    """
    SELECT count(*) FROM awc_crosscheck
    WHERE (CAST(:outcome AS text) IS NULL OR outcome = CAST(:outcome AS text))
      AND (CAST(:observed_from AS timestamptz) IS NULL
           OR hour_at >= CAST(:observed_from AS timestamptz))
      AND (CAST(:observed_to AS timestamptz) IS NULL
           OR hour_at < CAST(:observed_to AS timestamptz))
    """
)

_LAST_FAILURE = text(
    """
    SELECT station_icao, failed_at, outcome, detail
    FROM awc_fetch_failure
    ORDER BY failed_at DESC
    LIMIT 1
    """
)


async def list_results(
    register: AsyncSession,
    *,
    outcome: str | None,
    observed_from: datetime | None,
    observed_to: datetime | None,
    limit: int,
    offset: int,
) -> tuple[list[dict[str, Any]], int, dict[str, Any] | None]:
    """Newest hours first, filtered and paged in SQL; plus the latest failed fetch."""
    params = {
        "outcome": outcome,
        "observed_from": observed_from,
        "observed_to": observed_to,
    }
    total = await register.scalar(_COUNT, params)
    rows = await register.execute(_LIST, {**params, "limit": limit, "offset": offset})
    failure = (await register.execute(_LAST_FAILURE)).mappings().first()
    return (
        [dict(row) for row in rows.mappings()],
        int(total or 0),
        dict(failure) if failure else None,
    )
