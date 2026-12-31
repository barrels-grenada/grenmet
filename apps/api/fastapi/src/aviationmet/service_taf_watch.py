"""The TAF in force against the newest METAR or SPECI (#4102).

Worked out on a read, for the one TAF of each aerodrome that is in force
(``taf_in_force``). The report comes from the ``src.aerodrome_reports`` lookup, never a
new fetch. Nothing is stored or sent.
"""

import asyncio
import logging
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import get_args

from src import aerodrome_reports
from src.iwxxm import taf as taf_reader
from src.iwxxm import taf_watch
from src.utils.datetime import utc_now

from .models import Taf
from .schemas_taf import TafDifference, TafReportCheck
from .service_taf import fault_place

logger = logging.getLogger(__name__)

#: In force but nothing to compare with.
NO_REPORT = TafReportCheck(
    report=None, observed_at=None, differences=[], not_compared=[]
)

#: Seconds that all comparisons of one read may take together. The desk reads the TAF
#: again before it sends an amendment or a cancellation, so this read may not hang.
PATIENCE = 2.5

#: Lookups that were given up and still have to end.
_given_up: set[asyncio.Task[None]] = set()


async def checks(in_force: Iterable[Taf]) -> dict[str, TafReportCheck]:
    """The comparison for each of these TAFs, by TAF id. The caller asks for the TAFs in
    force only: one an aerodrome, so one look at the reports for each."""
    # Plain values: a lookup that is given up may not touch the request's session.
    asked = [_Asked.of(taf) for taf in in_force]
    found = {taf.id: NO_REPORT for taf in asked}
    if not asked:
        return found

    async def look() -> None:
        for taf in asked:
            found[taf.id] = await _check(taf)

    task = asyncio.create_task(look())
    try:
        # Not ``asyncio.timeout``: that waits until the session is closed, which hangs too.
        await asyncio.wait({task}, timeout=PATIENCE)
    finally:
        if not task.done():
            _given_up.add(task)
            task.add_done_callback(_given_up.discard)
            task.cancel()
            logger.warning(
                "aviationmet TAFs were not compared: the reports took too long"
            )
    return dict(found)


@dataclass(frozen=True)
class _Asked:
    id: str
    aerodrome: str
    valid_from: datetime
    text: str
    issued_at: datetime

    @classmethod
    def of(cls, taf: Taf) -> _Asked:
        return cls(
            taf.id,
            taf.aerodrome,
            taf.valid_from,
            taf.issued_text or "",
            taf.issued_at or utc_now(),
        )


async def _check(taf: _Asked) -> TafReportCheck:
    """A fault here must never hide the TAF."""
    report = None
    try:
        report = await aerodrome_reports.nearest(taf.aerodrome, utc_now())
        # A report from before the TAF began says nothing about it.
        if report is None or report.observed_at < taf.valid_from:
            return NO_REPORT
        return _compare(taf, report)
    except Exception as exc:
        # The TAF id and the place are enough to find it; the texts stay out of the log.
        # A warning: an open desk meets the same TAF again every 30 seconds.
        logger.warning(
            "aviationmet TAF %s could not be compared at %s",
            taf.id,
            fault_place(exc),
            extra={"area": "aviationmet", "error_type": type(exc).__name__},
        )
        if report is None:
            return NO_REPORT
        return TafReportCheck(
            report=report.text,
            observed_at=report.observed_at,
            differences=[],
            not_compared=list(get_args(taf_watch.WatchElement)),
        )


def _compare(taf: _Asked, report: aerodrome_reports.AerodromeReport) -> TafReportCheck:
    # Every weather group the desk accepts, also those without an IWXXM code.
    read = taf_reader.parse(taf.text, _aware(taf.issued_at), any_weather=True)
    found = taf_watch.compare(read, report.text, _aware(report.observed_at))
    return TafReportCheck(
        report=report.text,
        observed_at=report.observed_at,
        differences=[
            TafDifference(
                element=item.element, forecast=item.forecast, observed=item.observed
            )
            for item in found.differences
        ],
        not_compared=found.not_compared,
    )


def _aware(moment: datetime) -> datetime:
    return moment.replace(tzinfo=UTC)
