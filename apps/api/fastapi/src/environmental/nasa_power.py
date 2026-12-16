"""NASA POWER daily point client (#2425). Async httpx, no key, no xarray.

Daily rainfall (``PRECTOTCORR``, mm/day) and all-sky surface shortwave
irradiance (``ALLSKY_SFC_SW_DWN``, kWh/m2/day) for one point. The URL comes from
settings only; no user input reaches the host. Redirects are never followed and
environment proxies are ignored. A failure raises ``ProviderError`` so the caller
keeps the stored rows.
"""

from __future__ import annotations

import json
import logging
import math
from datetime import date
from typing import Any

import httpx

from .config import EnvironmentalConfig
from .points import Point

logger = logging.getLogger(__name__)

PARAMETERS = ("PRECTOTCORR", "ALLSKY_SFC_SW_DWN")
# NASA POWER marks a missing value with this fill value.
FILL_VALUE = -999.0
USER_AGENT = "barrels-gd-climate/1.0"
# A point query for a few months is a few kilobytes; refuse anything far larger.
MAX_BYTES = 2_000_000


class ProviderError(RuntimeError):
    """A NASA POWER request failed or answered something unusable."""


def make_client(config: EnvironmentalConfig) -> httpx.AsyncClient:
    """A client with explicit timeouts that ignores proxy and netrc settings."""
    return httpx.AsyncClient(
        timeout=httpx.Timeout(
            config.NASA_POWER_READ_TIMEOUT_SECONDS,
            connect=config.NASA_POWER_CONNECT_TIMEOUT_SECONDS,
        ),
        follow_redirects=False,
        trust_env=False,
        headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
    )


def _value(raw: Any) -> float | None:
    if isinstance(raw, bool) or not isinstance(raw, int | float):
        return None
    value = float(raw)
    if not math.isfinite(value) or value == FILL_VALUE:
        return None
    return value


def parse_daily(payload: Any) -> list[dict[str, Any]]:
    """Rows ``{day, precipitation_mm, solar_kwh_m2}`` oldest first.

    Fill values become None; a day with neither value is dropped."""
    try:
        parameter = payload["properties"]["parameter"]
        rain = parameter["PRECTOTCORR"]
        sun = parameter["ALLSKY_SFC_SW_DWN"]
    except (KeyError, TypeError) as exc:
        raise ProviderError("unexpected NASA POWER payload shape") from exc
    if not isinstance(rain, dict) or not isinstance(sun, dict):
        raise ProviderError("unexpected NASA POWER payload shape")
    rows: list[dict[str, Any]] = []
    for key in sorted(set(rain) | set(sun)):
        try:
            day = date.fromisoformat(str(key))
        except ValueError as exc:
            raise ProviderError("unexpected NASA POWER date key") from exc
        precipitation = _value(rain.get(key))
        solar = _value(sun.get(key))
        if precipitation is None and solar is None:
            continue
        rows.append(
            {"day": day, "precipitation_mm": precipitation, "solar_kwh_m2": solar}
        )
    return rows


async def fetch_daily(
    client: httpx.AsyncClient,
    config: EnvironmentalConfig,
    point: Point,
    *,
    start: date,
    end: date,
) -> list[dict[str, Any]]:
    """Daily rows for one point between start and end (inclusive, UTC dates)."""
    params = {
        "parameters": ",".join(PARAMETERS),
        "community": "RE",
        "latitude": str(point.lat),
        "longitude": str(point.lon),
        "start": start.strftime("%Y%m%d"),
        "end": end.strftime("%Y%m%d"),
        "format": "JSON",
    }
    body = bytearray()
    try:
        async with client.stream(
            "GET", config.NASA_POWER_BASE_URL, params=params
        ) as response:
            if response.status_code != 200:
                raise ProviderError(f"NASA POWER answered HTTP {response.status_code}")
            async for chunk in response.aiter_bytes():
                body.extend(chunk)
                if len(body) > MAX_BYTES:
                    raise ProviderError("NASA POWER payload too large")
    except httpx.HTTPError as exc:
        raise ProviderError(f"NASA POWER request failed: {type(exc).__name__}") from exc
    try:
        payload = json.loads(bytes(body))
    except ValueError as exc:
        raise ProviderError("NASA POWER answered invalid JSON") from exc
    return parse_daily(payload)
