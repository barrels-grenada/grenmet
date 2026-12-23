"""The TAF in force against the newest METAR or SPECI (#4102).

Worked out on a read, for the one TAF of each aerodrome that is in force. The report comes
from the ``src.aerodrome_reports`` lookup, never a new fetch. Nothing is stored or sent.
"""

import logging
from collections.abc import Iterable, Sequence
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import aerodrome_reports
from src.iwxxm import taf as taf_reader
from src.iwxxm import taf_watch
from src.utils.datetime import utc_now

from .models import Taf, TafMessageType, TafStatus
from .schemas_taf import TafDifference, TafReportCheck
from .service_taf import fault_place

logger = logging.getLogger(__name__)

#: In force but nothing to compare with.
NO_REPORT = TafReportCheck(report=None, observed_at=None, differences=[])


async def in_force(
    session: AsyncSession, *, organisation_id: str, aerodromes: Iterable[str]
) -> Sequence[Taf]:
    """The TAF in force at each aerodrome. Routine TAFs overlap: the one that began
    last replaces the others, and a cancellation in its place leaves none."""
    now = utc_now()
    rows = await session.scalars(
        select(Taf)
        .where(
            Taf.organisation_id == organisation_id,
            Taf.aerodrome.in_(set(aerodromes)),
            Taf.status == TafStatus.ISSUED.value,
            Taf.valid_from <= now,
            Taf.valid_to > now,
        )
        .distinct(Taf.aerodrome)
        .order_by(Taf.aerodrome, Taf.valid_from.desc(), Taf.issued_at.desc(), Taf.id)
    )
    cnl = TafMessageType.CANCELLATION.value
    return [taf for taf in rows if taf.message_type != cnl]


async def checks(
    session: AsyncSession, *, organisation_id: str, tafs: Sequence[Taf]
) -> dict[str, TafReportCheck]:
    """The comparison for those of ``tafs`` that are in force, by TAF id."""
    issued = {t.aerodrome: t for t in tafs if t.status == TafStatus.ISSUED.value}
    if not issued:
        return {}
    shown = {taf.id for taf in tafs}
    return {
        taf.id: await _check(taf)
        for taf in await in_force(
            session, organisation_id=organisation_id, aerodromes=issued
        )
        if taf.id in shown
    }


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
