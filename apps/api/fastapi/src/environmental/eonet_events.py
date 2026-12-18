"""NASA EONET natural-events client (#2430). Async httpx, no key, no xarray.

Open and recently closed natural events (volcanoes, wildfires, severe storms and
so on) within a radius of Grenada from the EONET v3 events API. The URL comes
from settings only; no user input reaches the host. Redirects are never followed
and environment proxies are ignored. A failure raises ``ProviderError`` so the
caller keeps the stored rows.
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
from .usgs_quakes import distance_km, is_clean

logger = logging.getLogger(__name__)

USER_AGENT = "barrels-gd-hazards/1.0"
# A month of events within 1000 km is tens of kilobytes; refuse anything far larger.
MAX_BYTES = 2_000_000
# Most events one request may return.
MAX_EVENTS = 500
URL_PREFIX = "https://eonet.gsfc.nasa.gov/"
KM_PER_DEGREE = 111.195


class ProviderError(RuntimeError):
    """An EONET request failed or answered something unusable."""


def make_client(config: EnvironmentalConfig) -> httpx.AsyncClient:
    """A client with explicit timeouts that ignores proxy and netrc settings."""
    return httpx.AsyncClient(
        timeout=httpx.Timeout(
            config.EONET_READ_TIMEOUT_SECONDS,
            connect=config.EONET_CONNECT_TIMEOUT_SECONDS,
        ),
        follow_redirects=False,
        trust_env=False,
        headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
    )


def bbox(radius_km: float) -> str:
    """EONET ``bbox`` (west, north, east, south) that contains the radius."""
    dlat = min(radius_km / KM_PER_DEGREE, 80.0)
    dlon = min(radius_km / (KM_PER_DEGREE * math.cos(math.radians(GRENADA_LAT))), 179)
    west, east = GRENADA_LON - dlon, GRENADA_LON + dlon
    north, south = GRENADA_LAT + dlat, GRENADA_LAT - dlat
    return f"{west:.2f},{north:.2f},{east:.2f},{south:.2f}"


def _number(raw: Any) -> float | None:
    if isinstance(raw, bool) or not isinstance(raw, int | float):
        return None
    try:
        value = float(raw)
    except OverflowError:
        return None
    return value if math.isfinite(value) else None


def safe_url(raw: Any) -> str | None:
    """The event page URL only when it is on the EONET host, else None."""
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


def _when(raw: Any) -> datetime | None:
    """A naive UTC datetime from an ISO 8601 string, or None."""
    if not isinstance(raw, str) or len(raw) > 40:
        return None
    try:
        parsed = datetime.fromisoformat(raw)
        if parsed.tzinfo is not None:
            parsed = parsed.astimezone(UTC).replace(tzinfo=None)
    except ValueError, OverflowError:
        return None
    return parsed


def _latest_point(geometry: Any) -> tuple[datetime, float, float, Any, Any] | None:
    """The newest usable Point as (date, lat, lon, magnitude, unit)."""
    if not isinstance(geometry, list):
        return None
    best: tuple[datetime, float, float, Any, Any] | None = None
    for entry in geometry:
        if not isinstance(entry, dict) or entry.get("type") != "Point":
            continue
        coords = entry.get("coordinates")
        when = _when(entry.get("date"))
        if not isinstance(coords, list) or len(coords) < 2 or when is None:
            continue
        lon, lat = _number(coords[0]), _number(coords[1])
        if lon is None or lat is None:
            continue
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue
        if best is None or when > best[0]:
            best = (
                when,
                lat,
                lon,
                entry.get("magnitudeValue"),
                entry.get("magnitudeUnit"),
            )
    return best


def _event(raw: Any, config: EnvironmentalConfig) -> dict[str, Any] | None:
    """One stored row, or None when the event is unusable or out of range."""
    if not isinstance(raw, dict):
        return None
    event_id = raw.get("id")
    title = _text(raw.get("title"), 300)
    categories = raw.get("categories")
    if not isinstance(event_id, str) or not event_id or len(event_id) > 40:
        return None
    if not is_clean(event_id):
        return None
    if title is None or not isinstance(categories, list) or not categories:
        return None
    category = categories[0]
    if not isinstance(category, dict):
        return None
    category_id = _text(category.get("id"), 40)
    if category_id is None:
        return None
    point = _latest_point(raw.get("geometry"))
    if point is None:
        return None
    when, lat, lon, magnitude, unit = point
    # Defence in depth: the query filters by box, but never trust it blindly.
    away = distance_km(lat, lon)
    if away > config.EONET_RADIUS_KM * 1.01:
        return None
    closed = _when(raw.get("closed"))
    sources = raw.get("sources")
    source = sources[0] if isinstance(sources, list) and sources else None
    return {
        "event_id": event_id,
        "title": title,
        "category_id": category_id,
        "category_title": _text(category.get("title"), 80) or category_id,
        "event_date": when,
        "latitude": lat,
        "longitude": lon,
        "distance_km": round(away, 1),
        "closed_at": closed,
        "magnitude_value": _number(magnitude),
        "magnitude_unit": _text(unit, 30),
        "source_id": _text(source.get("id"), 40) if isinstance(source, dict) else None,
        "url": safe_url(raw.get("link")),
    }


def parse_events(payload: Any, config: EnvironmentalConfig) -> list[dict[str, Any]]:
    """Rows for every usable event, newest first. Bad events are skipped."""
    if not isinstance(payload, dict) or not isinstance(payload.get("events"), list):
        raise ProviderError("unexpected EONET payload shape")
    rows = [row for e in payload["events"] if (row := _event(e, config)) is not None]
    skipped = len(payload["events"]) - len(rows)
    if skipped:
        logger.info("EONET: skipped %d unusable or out-of-range events", skipped)
    # One event id twice in a payload would make the upsert fail: keep the newest.
    newest: dict[str, dict[str, Any]] = {}
    for row in rows:
        kept = newest.get(row["event_id"])
        if kept is None or row["event_date"] > kept["event_date"]:
            newest[row["event_id"]] = row
    return sorted(newest.values(), key=lambda r: r["event_date"], reverse=True)


async def fetch_events(
    client: httpx.AsyncClient, config: EnvironmentalConfig
) -> list[dict[str, Any]]:
    """Open and closed events of the lookback window near Grenada."""
    params = {
        "status": "all",
        "days": str(config.EONET_LOOKBACK_DAYS),
        "bbox": bbox(config.EONET_RADIUS_KM),
        "limit": str(MAX_EVENTS),
    }
    if not config.EONET_BASE_URL.startswith(URL_PREFIX):
        raise ProviderError("EONET base URL is not on the EONET host")
    body = bytearray()
    try:
        async with client.stream(
            "GET", config.EONET_BASE_URL, params=params
        ) as response:
            if response.status_code != 200:
                raise ProviderError(f"EONET answered HTTP {response.status_code}")
            async for chunk in response.aiter_bytes():
                body.extend(chunk)
                if len(body) > MAX_BYTES:
                    raise ProviderError("EONET payload too large")
    except httpx.HTTPError as exc:
        raise ProviderError(f"EONET request failed: {type(exc).__name__}") from exc
    try:
        payload = json.loads(bytes(body))
    except (ValueError, RecursionError) as exc:
        raise ProviderError("EONET answered invalid JSON") from exc
    return parse_events(payload, config)
