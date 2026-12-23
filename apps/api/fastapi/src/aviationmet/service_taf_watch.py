"""The TAF in force against the newest METAR or SPECI (#4102).

Worked out on a read, for the one TAF of each aerodrome that is in force
(``taf_in_force``). The report comes from the ``src.aerodrome_reports`` lookup, never a
new fetch. Nothing is stored or sent.
"""

import logging
from collections.abc import Iterable
from datetime import UTC, datetime

from src import aerodrome_reports
from src.iwxxm import taf as taf_reader
from src.iwxxm import taf_watch
from src.utils.datetime import utc_now

from .models import Taf
from .schemas_taf import TafDifference, TafReportCheck
from .service_taf import fault_place

logger = logging.getLogger(__name__)

#: In force but nothing to compare with.
NO_REPORT = TafReportCheck(report=None, observed_at=None, differences=[])


async def checks(in_force: Iterable[Taf]) -> dict[str, TafReportCheck]:
    """The comparison for each of these TAFs, by TAF id. The caller asks for the TAFs in
    force only: one an aerodrome, so one look at the reports for each."""
    return {taf.id: await _check(taf) for taf in in_force}


async def _check(taf: Taf) -> TafReportCheck:
    """A fault here must never hide the TAF, so it reads as no report."""
    try:
        report = await aerodrome_reports.nearest(taf.aerodrome, utc_now())
        # A report from before the TAF began says nothing about it.
        if report is None or report.observed_at < taf.valid_from:
            return NO_REPORT
        return compare(taf, report)
    except Exception as exc:
        # The TAF id and the place are enough to find it; the texts stay out of the log.
        logger.error(
            "aviationmet TAF %s could not be compared at %s",
            taf.id,
            fault_place(exc),
            extra={"area": "aviationmet", "error_type": type(exc).__name__},
        )
        return NO_REPORT


def compare(taf: Taf, report: aerodrome_reports.AerodromeReport) -> TafReportCheck:
    # Every weather group the desk accepts, also those without an IWXXM code.
    read = taf_reader.parse(
        taf.issued_text or "", _aware(taf.issued_at or utc_now()), any_weather=True
    )
    found = taf_watch.differences(read, report.text, _aware(report.observed_at))
    return TafReportCheck(
        report=report.text,
        observed_at=report.observed_at,
        differences=[
            TafDifference(
                element=item.element, forecast=item.forecast, observed=item.observed
            )
            for item in found
        ],
    )


def _aware(moment: datetime) -> datetime:
    return moment.replace(tzinfo=UTC)
