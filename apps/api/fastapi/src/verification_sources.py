"""Published forecasts, observations and model references for verification (#4102).

Forecast verification compares what the Met Service published (``wxproducts``)
with what the station register approved (``eregister``). Both are products and
products never import one another (ADR-0077), so they meet here: each registers
its source from its manifest's ``registrations``, and ``forecast_verification``
asks this module without knowing who answers. TAF verification meets here the same
way: the TAF desk (``aviationmet``) gives the TAFs it issued and
``aviation_reports`` the METARs and SPECIs of the aerodrome. Model guidance
supplies an optional native IFS temperature reference for MBIA (#2426).

Plain data in, plain data out. Days are Grenada calendar days (UTC-4 all year).
An unregistered source returns an empty list or ``None`` for a single day.
If a registered forecast or observation source lacks its database address,
the deployed worker fails the scoring job. In local and test runs the forecasts are
then an empty list and the observations ``None``, so that stored scores stay as they
are. A missing observation is not zero rainfall and a missing forecast
is not a correct one.
"""

import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppException


class PeriodRefused(AppException):
    """A period that cannot be scored (422), in the shape every route documents: the
    reason is in ``detail``, and no single field is at fault."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason, 422)
        self.extra = {"errors": []}


@dataclass(frozen=True)
class ForecastDay:
    """The forecast for one day as it stood before that day began. The day runs from
    07:00 to 07:00, and its minimum is the lowest in those 24 hours."""

    day: date
    product_id: str
    revision: int
    published_at: datetime  # timezone aware
    max_c: Decimal | None
    min_c: Decimal | None
    #: ``True`` when the forecaster called for rain, ``False`` when not, ``None``
    #: when the product does not say.
    rain_expected: bool | None
    #: Where the wind comes from, degrees: one point, or the two ends of a sector.
    wind_from_deg: int | None = None
    wind_to_deg: int | None = None
    #: The range of the sustained wind in knots; a single value stands in the first.
    wind_min_kt: Decimal | None = None
    wind_max_kt: Decimal | None = None
    gust_kt: Decimal | None = None
    #: The minimum of the night before the day, as the
    #: issue stood at 20:00 ("Tonight").
    tonight_min_c: Decimal | None = None


@dataclass(frozen=True)
class ObservedDay:
    """What the approved register records for one day at one station."""

    day: date
    max_c: Decimal | None
    #: The lowest of the night that ends on the day, 18:00 to 07:00.
    min_c: Decimal | None
    #: The rainfall in millimetres from 08:00 of the day to 08:00 of the next;
    #: ``None`` when none was reported.
    rain_mm: Decimal | None
    #: The winds after 07:00 of the day up to 07:00 of the next: highest and mean of
    #: the hourly readings (ten minute means) in knots, the hours they come from, and their mean direction weighted by speed.
    wind_max_kt: Decimal | None = None
    wind_mean_kt: Decimal | None = None
    wind_dir_deg: int | None = None
    wind_hours: int = 0
    #: ``None`` when no gust was keyed: that is not a day without gusts.
    gust_kt: Decimal | None = None
    #: The lowest from 07:00 of the day to 07:00 of the next.
    day_min_c: Decimal | None = None


@dataclass(frozen=True)
class NativeReference:
    """MBIA temperature extrema estimated from three-hourly IFS samples."""

    day: date
    source: str
    label: str
    cycle_time: datetime  # timezone aware
    fetched_at: datetime  # timezone aware
    sampled_max_c: Decimal
    sampled_min_c: Decimal
    attribution: str
    disclaimer: str


@dataclass(frozen=True)
class IssuedTaf:
    """A TAF as issued: when, and its text."""

    issued_at: datetime  # timezone aware
    text: str


@dataclass(frozen=True)
class ReportText:
    """A METAR or SPECI as sent: the time it reports, its text, and when it was sent."""

    observed_at: datetime  # timezone aware
    text: str
    #: When it was sent, timezone aware. ``None`` when that is not known: it then says
    #: what was observed, never what a forecaster knew.
    issued_at: datetime | None


_CORRECTION = re.compile(r"COR|CC([A-Z])")


def correction_number(text: str) -> int:
    """0 for a first report, 1 for ``COR`` or ``CCA``, 2 for ``CCB``, and so on.

    It stands before the aerodrome, or after its time in some reports."""
    found = (_CORRECTION.fullmatch(word) for word in text.upper().split()[:4])
    return max((ord(m[1] or "A") - ord("A") + 1 for m in found if m), default=0)


#: ``(first day, last day)`` inclusive to one forecast per day that has one.
ForecastSource = Callable[[date, date], Awaitable[list[ForecastDay]]]
#: ``(station, first day, last day)`` inclusive to one entry per day with a record;
#: ``None`` when the register cannot be asked, which is not a register without readings.
ObservationSource = Callable[[str, date, date], Awaitable[list[ObservedDay] | None]]
#: Main database session and target Grenada day to a complete day-ahead estimate.
ReferenceSource = Callable[[AsyncSession, date], Awaitable[NativeReference | None]]
#: ``(main database session, organisation, aerodrome, start, stop)`` to the original
#: TAFs that organisation issued whose validity began from ``start`` up to ``stop``.
TafSource = Callable[
    [AsyncSession, str, str, datetime, datetime], Awaitable[list[IssuedTaf]]
]
#: ``(aerodrome, start, stop)`` to its METARs and SPECIs in time order, a correction
#: after the report it corrects.
ReportSource = Callable[[str, datetime, datetime], Awaitable[list[ReportText]]]

_forecasts: ForecastSource | None = None
_observations: ObservationSource | None = None
_native_reference: ReferenceSource | None = None
_tafs: TafSource | None = None
_reports: ReportSource | None = None


def register_forecasts(source: ForecastSource) -> None:
    """Install the one source of published forecasts."""
    global _forecasts
    if _forecasts is not None and _forecasts is not source:
        raise ValueError("Forecast verification already has a forecast source")
    _forecasts = source


def register_observations(source: ObservationSource) -> None:
    """Install the one source of approved observations."""
    global _observations
    if _observations is not None and _observations is not source:
        raise ValueError("Forecast verification already has an observation source")
    _observations = source


def register_native_reference(source: ReferenceSource) -> None:
    """Install the source of native IFS estimates independently of scoring."""
    global _native_reference
    if _native_reference is not None and _native_reference is not source:
        raise ValueError("Forecast verification already has a native reference source")
    _native_reference = source


def register_tafs(source: TafSource) -> None:
    """Install the one source of issued TAFs."""
    global _tafs
    if _tafs is not None and _tafs is not source:
        raise ValueError("Forecast verification already has a TAF source")
    _tafs = source


def register_reports(source: ReportSource) -> None:
    """Install the one source of METARs and SPECIs."""
    global _reports
    if _reports is not None and _reports is not source:
        raise ValueError("Forecast verification already has a report source")
    _reports = source


def sources_ready() -> bool:
    return _forecasts is not None and _observations is not None


async def forecast_days(first: date, last: date) -> list[ForecastDay]:
    return [] if _forecasts is None else await _forecasts(first, last)


async def observed_days(
    station: str, first: date, last: date
) -> list[ObservedDay] | None:
    return None if _observations is None else await _observations(station, first, last)


async def native_reference(session: AsyncSession, day: date) -> NativeReference | None:
    if _native_reference is None:
        return None
    return await _native_reference(session, day)


async def issued_tafs(
    session: AsyncSession,
    organisation_id: str,
    aerodrome: str,
    start: datetime,
    stop: datetime,
) -> list[IssuedTaf]:
    if _tafs is None:
        return []
    return await _tafs(session, organisation_id, aerodrome, start, stop)


async def reports(aerodrome: str, start: datetime, stop: datetime) -> list[ReportText]:
    return [] if _reports is None else await _reports(aerodrome, start, stop)
