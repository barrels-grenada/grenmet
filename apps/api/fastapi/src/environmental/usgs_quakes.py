"""USGS earthquake client (#2430). Async httpx, no key, no xarray.

Earthquakes within a radius of Grenada from the USGS FDSN event service as
GeoJSON. The URL comes from settings only; no user input reaches the host.
Redirects are never followed and environment proxies are ignored. A failure
raises ``ProviderError`` so the caller keeps the stored rows.
"""

from __future__ import annotations

import json
import logging
import math
from datetime import UTC, datetime
from typing import Any

import httpx

from .config import EnvironmentalConfig
from .points import GRENADA_LAT, GRENADA_LON

logger = logging.getLogger(__name__)

USER_AGENT = "barrels-gd-hazards/1.0"
# A month of events within 500 km is tens of kilobytes; refuse anything far larger.
MAX_BYTES = 2_000_000
# Most events one request may return (USGS caps a query at 20000).
MAX_EVENTS = 500
EARTH_RADIUS_KM = 6371.0088


class ProviderError(RuntimeError):
    """A USGS request failed or answered something unusable."""


def make_client(config: EnvironmentalConfig) -> httpx.AsyncClient:
    """A client with explicit timeouts that ignores proxy and netrc settings."""
    return httpx.AsyncClient(
        timeout=httpx.Timeout(
            config.USGS_QUAKES_READ_TIMEOUT_SECONDS,
            connect=config.USGS_QUAKES_CONNECT_TIMEOUT_SECONDS,
        ),
        follow_redirects=False,
        trust_env=False,
        headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
    )


def distance_km(lat: float, lon: float) -> float:
    """Great-circle distance from the centre of Grenada (haversine)."""
    phi1, phi2 = math.radians(GRENADA_LAT), math.radians(lat)
    dphi = phi2 - phi1
    dlam = math.radians(lon - GRENADA_LON)
    a = (
        math.sin(dphi / 2) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(dlam / 2) ** 2
    )
    return 2 * EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(a)))


def _number(raw: Any) -> float | None:
    if isinstance(raw, bool) or not isinstance(raw, int | float):
        return None
    try:
        value = float(raw)
    except OverflowError:
        return None
    return value if math.isfinite(value) else None


URL_PREFIX = "https://earthquake.usgs.gov/"


def is_clean(text: str) -> bool:
    """False for a NUL or a lone surrogate: PostgreSQL text cannot store either."""
    if "\x00" in text:
        return False
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def safe_url(raw: Any) -> str | None:
    """The event page URL only when it is on the USGS site, else None."""
    if (
        isinstance(raw, str)
        and len(raw) <= 500
        and raw.startswith(URL_PREFIX)
        and is_clean(raw)
    ):
        return raw
    return None


def _text(raw: Any, limit: int) -> str | None:
    """Text for storage, or None when empty or holding a NUL or lone surrogate."""
    if not isinstance(raw, str) or not raw or not is_clean(raw):
        return None
    return raw[:limit]


def _event(feature: Any, config: EnvironmentalConfig) -> dict[str, Any] | None:
    """One stored row, or None when the feature is unusable or out of range."""
    if not isinstance(feature, dict):
        return None
    props = feature.get("properties")
    geometry = feature.get("geometry")
    event_id = feature.get("id")
    if not isinstance(props, dict) or not isinstance(geometry, dict):
        return None
    coords = geometry.get("coordinates")
    if not isinstance(event_id, str) or not event_id or len(event_id) > 60:
        return None
    if not is_clean(event_id):
        return None
    if not isinstance(coords, list) or len(coords) < 2:
        return None
    lon, lat = _number(coords[0]), _number(coords[1])
    depth = _number(coords[2]) if len(coords) > 2 else None
    magnitude = _number(props.get("mag"))
    millis = _number(props.get("time"))
    if lon is None or lat is None or magnitude is None or millis is None:
        return None
    if not (-90 <= lat <= 90 and -180 <= lon <= 180 and -2 <= magnitude <= 10):
        return None
    if magnitude < config.USGS_QUAKES_MIN_MAGNITUDE:
        return None
    # Defence in depth: the query filters by radius, but never trust it blindly.
    away = distance_km(lat, lon)
    if away > config.USGS_QUAKES_RADIUS_KM * 1.01:
        return None
    try:
        occurred = datetime.fromtimestamp(millis / 1000, UTC).replace(tzinfo=None)
    except OverflowError, OSError, ValueError:
        return None
    event_type = props.get("type")
    if isinstance(event_type, str) and event_type != "earthquake":
        return None
    return {
        "event_id": event_id,
        "occurred_at": occurred,
        "magnitude": magnitude,
        "magnitude_type": _text(props.get("magType"), 20),
        "place": _text(props.get("place"), 300),
        "latitude": lat,
        "longitude": lon,
        "depth_km": depth,
        "distance_km": round(away, 1),
        "url": safe_url(props.get("url")),
        "tsunami": props.get("tsunami") == 1,
    }


def parse_events(payload: Any, config: EnvironmentalConfig) -> list[dict[str, Any]]:
    """Rows for every usable feature, newest first. Bad features are skipped."""
    if not isinstance(payload, dict) or not isinstance(payload.get("features"), list):
        raise ProviderError("unexpected USGS payload shape")
    parsed = [
        row for f in payload["features"] if (row := _event(f, config)) is not None
    ]
    skipped = len(payload["features"]) - len(parsed)
    # A repeated id would make the upsert fail ("cannot affect row a second
    # time") and roll back the batch; keep the last occurrence.
    rows = list({row["event_id"]: row for row in parsed}.values())
    if skipped:
        logger.info(
            "USGS quakes: skipped %d unusable or out-of-range features", skipped
        )
    rows.sort(key=lambda r: r["occurred_at"], reverse=True)
    return rows


async def fetch_events(
    client: httpx.AsyncClient, config: EnvironmentalConfig, *, start: datetime
) -> list[dict[str, Any]]:
    """Events since ``start`` (UTC) within the configured radius of Grenada."""
    params = {
        "format": "geojson",
        "latitude": str(GRENADA_LAT),
        "longitude": str(GRENADA_LON),
        "maxradiuskm": str(config.USGS_QUAKES_RADIUS_KM),
        "minmagnitude": str(config.USGS_QUAKES_MIN_MAGNITUDE),
        "starttime": start.strftime("%Y-%m-%dT%H:%M:%S"),
        "orderby": "time",
        "limit": str(MAX_EVENTS),
    }
    body = bytearray()
    try:
        async with client.stream(
            "GET", config.USGS_QUAKES_BASE_URL, params=params
        ) as response:
            if response.status_code != 200:
                raise ProviderError(f"USGS answered HTTP {response.status_code}")
            async for chunk in response.aiter_bytes():
                body.extend(chunk)
                if len(body) > MAX_BYTES:
                    raise ProviderError("USGS payload too large")
    except httpx.HTTPError as exc:
        raise ProviderError(f"USGS request failed: {type(exc).__name__}") from exc
    try:
        payload = json.loads(bytes(body))
    except (RecursionError, OverflowError, ValueError, TypeError) as exc:
        raise ProviderError("USGS answered invalid JSON") from exc
    return parse_events(payload, config)
