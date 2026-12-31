"""The forecast part of the daily climate newsletter (#2873): the forecast lines.

Installed by ``register()`` from the forecasts manifest's ``registrations``, so
the subscriptions platform module imports no forecasts code. Moved unchanged
from ``subscriptions.newsletter`` (``forecast_lines``, ``load_forecast_lines``);
moved from wxproducts to forecasts in #3001.
"""

import logging
from datetime import datetime
from typing import Any

from sqlalchemy.exc import SQLAlchemyError

from src import published_products
from src.subscriptions import newsletter

from . import service as weather_forecast

logger = logging.getLogger(__name__)

FORECAST_DAYS = 2
#: How the summary of a made-up forecast starts (``scripts/sample_data/weather.py``).
SAMPLE_MARK = "SAMPLE DATA"


def forecast_lines(forecast: Any) -> list[str]:
    """One line per forecast day: the high and low in degrees Celsius (WMO units).

    A made-up forecast is left out: the line would quote its numbers without its mark.
    """
    lines: list[str] = []
    for period in forecast.periods[:FORECAST_DAYS]:
        if period.details.get("summary", "").startswith(SAMPLE_MARK):
            continue
        parts: list[str] = []
        if period.high is not None:
            parts.append(f"high {round(period.high)} °C")
        if period.low is not None:
            parts.append(f"low {round(period.low)} °C")
        if parts:
            lines.append(f"{period.date}: {', '.join(parts)}")
    return lines


async def load_forecast_lines(now: datetime) -> list[str]:
    """Forecast summary from the weather products database; empty when unavailable."""
    async with published_products.open_session() as weather:
        if weather is None:
            return []
        try:
            forecast = await weather_forecast.load_forecast(weather, now)
        except SQLAlchemyError, OSError, ValueError:
            logger.warning("Newsletter forecast unavailable")
            return []
    return forecast_lines(forecast)


def register() -> None:
    newsletter.set_forecast_source(load_forecast_lines)
