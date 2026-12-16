"""First QMS (quality management) figures for GMS, from data the system already keeps.

GMS reports five service targets. Only those the system records are computed; the
others are returned with a ``null`` value and the reason, never estimated.

* ``products_on_time`` (target 95%): hourly SYNOP of station 78958 sent to WIS2 within
  ``deliveries.ON_TIME_MINUTES`` of the observation hour, from the eRegister send log
  (``deliveries.py``). Forecasts, TAF and warnings are not in that log.
* ``archive_completeness`` (target 100%): hours (00 to 23 UTC) of station 78958 whose
  hour has ended and that hold an accepted or historical register record, from the
  separate register database. It covers the SYNOP archive only.
* ``website_availability``, ``cap_feed_availability``: share of passing uptime probes
  in the range, from the monitoring history (``monitoring.uptime``; eRegister is a
  product module and may import the platform module). No probe in the range gives
  ``null`` and "no data", never 100%.
* ``metar_availability``: nothing records a METAR issue, so it is ``null``.

All days and hours are UTC; the range is whole UTC days. Pure functions take plain
data; the two reads at the bottom fetch it.
"""

import math
from collections.abc import Iterable, Mapping
from datetime import UTC, date, datetime, time, timedelta
from typing import Final

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.monitoring import uptime

from . import deliveries
from .schemas import QmsMetric, QmsMetricStatus, QmsMetricUnit

STATION_ID: Final = "78958"
MAX_DAYS: Final = 366
#: Earliest day a range may name; keeps date arithmetic far from ``date.min``.
EARLIEST_DAY: Final = date(2000, 1, 1)
#: Records that count as archived: QC-accepted, or the imported archive.
ARCHIVED_STATES: Final = ("accepted", "historical")

PRODUCTS_ON_TIME_TARGET: Final = 95.0
ARCHIVE_COMPLETENESS_TARGET: Final = 100.0
METAR_AVAILABILITY_TARGET: Final = 98.0
WEBSITE_AVAILABILITY_TARGET: Final = 99.5
CAP_FEED_AVAILABILITY_TARGET: Final = 99.9

NOTHING_DUE: Final = "No hour in the range has come due yet."
NO_PROBES: Final = (
    "No uptime probe ran in this range (probes are not configured here, or began "
    "after it), so there is no data to report."
)


def _percent(part: int, whole: int) -> float:
    """Percent rounded down to two places, so 94.999 never reads as a met 95."""
    return math.floor(part * 10_000 / whole) / 100


def _metric(
    *,
    key: str,
    label: str,
    target: float,
    scope: str,
    part: int | None = None,
    whole: int | None = None,
    reason: str | None = None,
    unit: QmsMetricUnit = "hours",
) -> QmsMetric:
    measured = part is not None and whole is not None and whole > 0
    status: QmsMetricStatus = "unmeasured"
    value: float | None = None
    if measured and part is not None and whole is not None:
        value = _percent(part, whole)
        status = "met" if part * 100 >= target * whole else "not_met"
        reason = None
    elif reason is None:
        reason = NOTHING_DUE
    return QmsMetric(
        key=key,
        label=label,
        target_percent=target,
        value_percent=value,
        status=status,
        numerator=part if measured else None,
        denominator=whole if measured else None,
        scope=scope,
        unit=unit,
        unmeasured_reason=reason,
    )


def products_on_time(
    rows: Iterable[tuple[datetime, datetime]], *, now: datetime, first: date, last: date
) -> QmsMetric:
    figures = deliveries.summarise_range(rows, now=now, first=first, last=last)
    expected = sum(day.expected for day in figures)
    on_time = sum(day.on_time for day in figures)
    return _metric(
        key="products_on_time",
        label="Products issued on time",
        target=PRODUCTS_ON_TIME_TARGET,
        scope=(
            f"Hourly SYNOP of station {STATION_ID} sent to WIS2 within "
            f"{deliveries.ON_TIME_MINUTES} minutes of the observation hour, from the "
            "eRegister send log. Forecasts, TAF and warnings are not measured."
        ),
        part=on_time,
        whole=expected,
    )


def due_hours(first: date, last: date, *, now: datetime) -> list[datetime]:
    """Hours of the range that have ended by ``now``."""
    now = now.astimezone(UTC)
    start = datetime.combine(first, time(0), tzinfo=UTC)
    count = ((last - first).days + 1) * 24
    hours = (start + timedelta(hours=n) for n in range(count))
    return [hour for hour in hours if hour + timedelta(hours=1) <= now]


def archive_completeness(
    archived: Iterable[datetime], *, now: datetime, first: date, last: date
) -> QmsMetric:
    held = {
        moment.astimezone(UTC).replace(minute=0, second=0, microsecond=0)
        for moment in archived
    }
    due = due_hours(first, last, now=now)
    return _metric(
        key="archive_completeness",
        label="Archive completeness",
        target=ARCHIVE_COMPLETENESS_TARGET,
        scope=(
            f"Hours of station {STATION_ID} with an accepted or historical SYNOP in the "
            "register, of the hours that have ended. Other products are not measured."
        ),
        part=sum(1 for hour in due if hour in held),
        whole=len(due),
    )


def unmeasured_targets() -> list[QmsMetric]:
    return [
        _metric(
            key="metar_availability",
            label="METAR availability",
            target=METAR_AVAILABILITY_TARGET,
            scope="METAR issued for the aerodrome.",
            reason=(
                "No METAR issue log exists. The register builds METAR text for the "
                "observer to copy and compares it with the Aviation Weather Center "
                "only as an advisory; neither records whether a METAR went out."
            ),
        ),
    ]


#: (monitoring target, key, label, goal, scope)
_UPTIME_TARGETS: Final = (
    (
        uptime.WEBSITE,
        "website_availability",
        "Website availability",
        WEBSITE_AVAILABILITY_TARGET,
        "Share of scheduled probes of the public GMS website that passed, in the range.",
    ),
    (
        uptime.CAP_FEED,
        "cap_feed_availability",
        "CAP feed availability",
        CAP_FEED_AVAILABILITY_TARGET,
        "Share of scheduled probes of the public CAP alert feed that passed, in the range.",
    ),
)


def uptime_metrics(figures: Mapping[str, tuple[int, int]]) -> list[QmsMetric]:
    """Availability from ``{target: (checks, passing checks)}``; no checks is no data."""
    return [
        _metric(
            key=key,
            label=label,
            target=goal,
            scope=scope,
            part=figures.get(name, (0, 0))[1],
            whole=figures.get(name, (0, 0))[0],
            reason=NO_PROBES,
            unit="checks",
        )
        for name, key, label, goal, scope in _UPTIME_TARGETS
    ]


async def uptime_figures(
    session: AsyncSession, *, first: date, last: date
) -> dict[str, tuple[int, int]]:
    """Probe counts per target for the whole UTC days ``first`` to ``last``."""
    start = datetime.combine(first, time(0))
    end = datetime.combine(last + timedelta(days=1), time(0))
    figures: dict[str, tuple[int, int]] = {}
    for name, *_ in _UPTIME_TARGETS:
        found = await uptime.availability(session, target=name, start=start, end=end)
        figures[name] = (found.checks, found.ok_checks)
    return figures


async def archived_hours(
    register: AsyncSession, *, station_id: str, first: date, last: date
) -> list[datetime]:
    """Distinct UTC hours of the range holding an archived SYNOP of the station."""
    start = datetime.combine(first, time(0), tzinfo=UTC)
    end = datetime.combine(last + timedelta(days=1), time(0), tzinfo=UTC)
    result = await register.execute(
        text(
            "SELECT DISTINCT date_trunc('hour', observed_at, 'UTC') AS hour"
            " FROM register_observations"
            " WHERE station_id = :station AND kind = 'SYNOP'"
            " AND state::text = ANY(:states)"
            " AND observed_at >= :start AND observed_at < :end"
        ),
        {
            "station": station_id,
            "states": list(ARCHIVED_STATES),
            "start": start,
            "end": end,
        },
    )
    return [row.hour for row in result.all()]
