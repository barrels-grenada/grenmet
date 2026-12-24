"""The Met Service's observations as the source of aerodrome reports (#2888).

Registered with ``src.aerodrome_reports`` from this module's manifest, so
incidents read the report at an incident's time without importing this module.
It reads the weather database through the kernel session hook
(``src.alert_sources``), so it imports no wxproducts code (#3001).
"""

import asyncio
import logging
from datetime import UTC, datetime

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from src import aerodrome_reports, alert_sources, verification_sources
from src.aerodrome_reports import AFTER, BEFORE, LAST_WITHIN, AerodromeReport, Latest
from src.exceptions import AppException

from .observation_service import list_observations
from .observations import ObservationKind

logger = logging.getLogger(__name__)


#: For the report and the time of the last one together: a page waits for both, and
#: the GMS website gives up after five seconds.
READ_SECONDS = 3
KINDS: tuple[ObservationKind, ...] = ("METAR", "SPECI")


async def nearest_report(station: str, at: datetime) -> AerodromeReport | None:
    """The METAR or SPECI of ``station`` nearest ``at`` (naive UTC) in the window.

    ``None`` when the observation store is not configured, cannot be reached or
    holds nothing there."""
    return (await _read(station, at, last=False)).report


async def latest_report(station: str, at: datetime) -> Latest:
    """The same, and without one when the last was observed, all in one short read."""
    return await _read(station, at, last=True)


async def _read(station: str, at: datetime, *, last: bool) -> Latest:
    try:
        async with (
            asyncio.timeout(READ_SECONDS if last else None),
            alert_sources.open_weather_session() as session,
        ):
            report = await _nearest(session, station, at)
            if report is not None or not last:
                return Latest(report)
            return Latest(last_observed_at=await _last_time(session, station, at))
    except AppException:
        # No weather database is configured (or none registered): no report.
        return Latest(readable=False)
    except (SQLAlchemyError, OSError, TimeoutError, ValueError) as exc:
        logger.warning(
            "Weather observations could not be read for an aerodrome report",
            extra={"station": station, "error": type(exc).__name__},
        )
        return Latest(readable=False)


async def _nearest(
    session: AsyncSession, station: str, at: datetime
) -> AerodromeReport | None:
    moment = at.replace(tzinfo=UTC)
    found: list[tuple[AerodromeReport, datetime]] = []
    for kind in KINDS:
        rows = await list_observations(
            session,
            kind=kind,
            station=station,
            start=moment - BEFORE,
            end=moment + AFTER,
            limit=20,
        )
        for row in rows:
            text = row.provenance.raw_tac
            if row.observed_at is None or not text:
                continue
            report = AerodromeReport(
                station=station,
                observed_at=row.observed_at.astimezone(UTC).replace(tzinfo=None),
                text=text.strip()[:1000],
            )
            found.append((report, row.issued_at or row.observed_at))
    if not found:
        return None
    # A correction repeats the time of its report: of two reports of one time the last
    # one counts, as in ``verification_source``.
    nearest, _ = max(
        found,
        key=lambda item: (
            -abs(item[0].observed_at - at),
            item[1],
            verification_sources.correction_number(item[0].text),
            item[0].text,
        ),
    )
    return nearest


async def _last_time(
    session: AsyncSession, station: str, at: datetime
) -> datetime | None:
    moment = at.replace(tzinfo=UTC)
    found: list[datetime] = []
    for kind in KINDS:
        rows = await list_observations(
            session,
            kind=kind,
            station=station,
            start=moment - LAST_WITHIN,
            end=moment,
            limit=20,
        )
        found += [
            row.observed_at.astimezone(UTC).replace(tzinfo=None)
            for row in rows
            if row.observed_at is not None and row.provenance.raw_tac
        ]
    return max(found, default=None)


def register() -> None:
    aerodrome_reports.register(nearest_report, latest_report)
