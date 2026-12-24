"""METARs and SPECIs as the observed side of TAF verification (#4102).

Registered with ``src.verification_sources`` from this module's manifest, so the
verification module reads reports without importing this one. It reads the weather
database through the kernel session hook, like ``aerodrome_reports``. A weather
database that is not there raises (503): a missing store is not an unobserved day.
"""

from datetime import UTC, datetime

from sqlalchemy.exc import SQLAlchemyError

from src import alert_sources, verification_sources
from src.verification_sources import PeriodRefused, ReportText

from .observation_service import list_observations
from .observations import ObservationKind

#: Above a report every ten minutes of the longest period asked for. As many as this
#: is refused: the oldest would be missing without a word.
MAX_REPORTS = 20_000
MAX_REPORT_CHARS = 1000


async def reports_between(
    aerodrome: str, start: datetime, stop: datetime
) -> list[ReportText]:
    try:
        return await _read(aerodrome, start, stop)
    except (SQLAlchemyError, OSError) as exc:  # a timeout is an OSError
        raise alert_sources.WeatherUnavailable from exc


async def _read(aerodrome: str, start: datetime, stop: datetime) -> list[ReportText]:
    kinds: tuple[ObservationKind, ...] = ("METAR", "SPECI")
    found: list[ReportText] = []
    async with alert_sources.open_weather_session() as session:
        for kind in kinds:
            rows = await list_observations(
                session,
                kind=kind,
                station=aerodrome,
                start=start,
                end=stop,
                limit=MAX_REPORTS,
            )
            if len(rows) >= MAX_REPORTS:
                raise PeriodRefused("The period has too many reports to score")
            for row in rows:
                if row.observed_at is None:
                    continue
                # A report stored without its text says nothing, and ends the one
                # before it like any other that says nothing.
                text = row.provenance.raw_tac or ""
                found.append(
                    ReportText(
                        row.observed_at.astimezone(UTC),
                        text.strip()[:MAX_REPORT_CHARS],
                        row.issued_at,
                    )
                )
    # A correction repeats the time of its report and is issued after it, or in the
    # same minute: of two reports of one time the last one counts, and one without
    # a text never before one that has it.
    return sorted(
        found,
        key=lambda report: (
            report.observed_at,
            report.text != "",
            report.issued_at or report.observed_at,
            verification_sources.correction_number(report.text),
            report.text,
        ),
    )


def register() -> None:
    verification_sources.register_reports(reports_between)
