"""Published forecasts and approved observations for forecast verification (#4102).

Forecast verification compares what the Met Service published (``wxproducts``)
with what the station register approved (``eregister``). Both are products and
products never import one another (ADR-0077), so they meet here: each registers
its source from its manifest's ``registrations``, and ``forecast_verification``
asks this module without knowing who answers.

Plain data in, plain data out. Days are Grenada calendar days (UTC-4 all year).
With no source registered (a module switched off, a database not configured)
the answer is an empty list, never a guess: a missing observation is not zero
rainfall and a missing forecast is not a correct one.
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal


@dataclass(frozen=True)
class ForecastDay:
    """The forecast for one day as it stood before that day began."""

    day: date
    product_id: str
    revision: int
    published_at: datetime  # timezone aware
    max_c: Decimal | None
    min_c: Decimal | None
    #: ``True`` when the forecaster called for rain, ``False`` when not, ``None``
    #: when the product does not say.
    rain_expected: bool | None


@dataclass(frozen=True)
class ObservedDay:
    """What the approved register records for one day at one station."""

    day: date
    max_c: Decimal | None
    min_c: Decimal | None
    #: The 24 hour rainfall total in millimetres; ``None`` when none was reported.
    rain_mm: Decimal | None


#: ``(first day, last day)`` inclusive to one forecast per day that has one.
ForecastSource = Callable[[date, date], Awaitable[list[ForecastDay]]]
#: ``(station, first day, last day)`` inclusive to one entry per day with a record.
ObservationSource = Callable[[str, date, date], Awaitable[list[ObservedDay]]]

_forecasts: ForecastSource | None = None
_observations: ObservationSource | None = None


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


def sources_ready() -> bool:
    return _forecasts is not None and _observations is not None


async def forecast_days(first: date, last: date) -> list[ForecastDay]:
    return [] if _forecasts is None else await _forecasts(first, last)


async def observed_days(station: str, first: date, last: date) -> list[ObservedDay]:
    return [] if _observations is None else await _observations(station, first, last)
