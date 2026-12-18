"""Open-Meteo reference forecast client (#2426). Async httpx, no key.

A daily forecast for the MBIA grid point, kept beside the Met Service forecast so
the verification read can show whether we beat a free global model. The URL comes
from settings only; no user input reaches the host. Redirects are never followed
and environment proxies are ignored. A failure raises ``ProviderError`` so the
caller keeps the stored rows. Open-Meteo's free tier is non-commercial: the flag
stays off until the licence or plan is decided.
"""

from __future__ import annotations

import json
import logging
import math
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

import httpx

from .config import ReferenceConfig

logger = logging.getLogger(__name__)

SOURCE = "open-meteo"
#: ECMWF's IFS 0.25 degree model, asked of the same endpoint (JSON, no GRIB).
ECMWF_SOURCE = "ecmwf-ifs025"
ECMWF_MODEL = "ecmwf_ifs025"
#: Maurice Bishop International Airport (78958).
MBIA_LAT = 12.0042
MBIA_LON = -61.7862
TIMEZONE = "America/Grenada"
#: Days asked for: today, tomorrow and the day after.
FORECAST_DAYS = 3
USER_AGENT = "barrels-gd-verification/1.0"
# Three days of daily values are about a kilobyte; refuse anything far larger.
MAX_BYTES = 200_000


class ProviderError(RuntimeError):
    """An Open-Meteo request failed or answered something unusable."""


def make_client(config: ReferenceConfig) -> httpx.AsyncClient:
    """A client with explicit timeouts that ignores proxy and netrc settings."""
    return httpx.AsyncClient(
        timeout=httpx.Timeout(
            config.OPEN_METEO_READ_TIMEOUT_SECONDS,
            connect=config.OPEN_METEO_CONNECT_TIMEOUT_SECONDS,
        ),
        follow_redirects=False,
        trust_env=False,
        headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
    )


def _number(raw: Any, low: float, high: float, places: str) -> Decimal | None:
    if isinstance(raw, bool) or not isinstance(raw, int | float):
        return None
    try:
        value = float(raw)
    except (OverflowError, ValueError, TypeError) as exc:
        raise ProviderError("Open-Meteo sent a number out of range") from exc
    if not math.isfinite(value) or not low <= value <= high:
        return None
    return Decimal(str(value)).quantize(Decimal(places), rounding=ROUND_HALF_UP)


def parse_daily(payload: Any) -> list[dict[str, Any]]:
    """Rows ``{day, max_c, min_c, precipitation_mm}``, oldest first.

    An unusable value becomes None; a day with none usable is dropped."""
    try:
        daily = payload["daily"]
        days = daily["time"]
        maxima = daily["temperature_2m_max"]
        minima = daily["temperature_2m_min"]
        rain = daily["precipitation_sum"]
    except (KeyError, TypeError) as exc:
        raise ProviderError("unexpected Open-Meteo payload shape") from exc
    if not all(isinstance(item, list) for item in (days, maxima, minima, rain)):
        raise ProviderError("unexpected Open-Meteo payload shape")
    if not len(days) == len(maxima) == len(minima) == len(rain):
        raise ProviderError("Open-Meteo series differ in length")
    rows: list[dict[str, Any]] = []
    for key, high, low, wet in zip(days, maxima, minima, rain, strict=True):
        try:
            day = date.fromisoformat(str(key))
        except ValueError as exc:
            raise ProviderError("unexpected Open-Meteo date key") from exc
        row = {
            "day": day,
            "max_c": _number(high, -90, 60, "0.1"),
            "min_c": _number(low, -90, 60, "0.1"),
            "precipitation_mm": _number(wet, 0, 2000, "0.1"),
        }
        if all(row[name] is None for name in ("max_c", "min_c", "precipitation_mm")):
            continue
        rows.append(row)
    rows.sort(key=lambda r: r["day"])
    return rows


async def fetch_daily(
    client: httpx.AsyncClient, config: ReferenceConfig, *, model: str | None = None
) -> list[dict[str, Any]]:
    """The daily forecast for MBIA, from today (Grenada) for ``FORECAST_DAYS``.

    ``model`` is a fixed constant of ours (``ECMWF_MODEL``), never user input; one
    model keeps the unsuffixed series names ``parse_daily`` reads."""
    params = {
        "latitude": str(MBIA_LAT),
        "longitude": str(MBIA_LON),
        "daily": "temperature_2m_max,temperature_2m_min,precipitation_sum",
        "timezone": TIMEZONE,
        "forecast_days": str(FORECAST_DAYS),
    }
    if model is not None:
        params["models"] = model
    body = bytearray()
    try:
        async with client.stream(
            "GET", config.OPEN_METEO_BASE_URL, params=params
        ) as response:
            if response.status_code != 200:
                raise ProviderError(f"Open-Meteo answered HTTP {response.status_code}")
            async for chunk in response.aiter_bytes():
                body.extend(chunk)
                if len(body) > MAX_BYTES:
                    raise ProviderError("Open-Meteo payload too large")
    except httpx.HTTPError as exc:
        raise ProviderError(f"Open-Meteo request failed: {type(exc).__name__}") from exc
    try:
        payload = json.loads(bytes(body))
    except (RecursionError, OverflowError, ValueError, TypeError) as exc:
        raise ProviderError("Open-Meteo answered invalid JSON") from exc
    return parse_daily(payload)
