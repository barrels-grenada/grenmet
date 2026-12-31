"""The Met Service's observations as the source of aerodrome reports (#2888).

Registered with ``src.aerodrome_reports`` from this module's manifest, so
incidents read the report at an incident's time without importing this module.
It reads the weather database through the kernel session hook
(``src.alert_sources``), so it imports no wxproducts code (#3001).
"""

import logging
from datetime import UTC, datetime

from sqlalchemy.exc import SQLAlchemyError

from src import aerodrome_reports, alert_sources, verification_sources
from src.aerodrome_reports import AFTER, BEFORE, AerodromeReport
from src.exceptions import AppException

from .observation_service import list_observations
from .observations import ObservationKind

logger = logging.getLogger(__name__)


async def nearest_report(station: str, at: datetime) -> AerodromeReport | None:
    """The METAR or SPECI of ``station`` nearest ``at`` (naive UTC) in the window.

    ``None`` when the observation store is not configured, cannot be reached or
    holds nothing there."""
    moment = at.replace(tzinfo=UTC)
    found: list[tuple[AerodromeReport, datetime]] = []
    kinds: tuple[ObservationKind, ...] = ("METAR", "SPECI")
    try:
        async with alert_sources.open_weather_session() as session:
            for kind in kinds:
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
                        observed_at=row.observed_at.astimezone(UTC).replace(
                            tzinfo=None
                        ),
                        text=text.strip()[:1000],
                    )
                    found.append((report, row.issued_at or row.observed_at))
    except AppException:
        # No weather database is configured (or none registered): no report.
        return None
    except (SQLAlchemyError, OSError, TimeoutError, ValueError) as exc:
        logger.warning(
            "Weather observations could not be read for an aerodrome report",
            extra={"station": station, "error": type(exc).__name__},
        )
        return None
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


def register() -> None:
    aerodrome_reports.register(nearest_report)
