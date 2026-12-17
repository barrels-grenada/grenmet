"""NOAA SWPC space-weather client (#2430). Async httpx, no key.

The current G, S and R scales (``noaa-scales.json``) and the alert list
(``alerts.json``) from the SWPC products service. The URL comes from settings
only and must stay on a SWPC host; no user input reaches it. Redirects are never
followed and environment proxies are ignored. A failure raises ``ProviderError``
so the caller keeps the stored rows.
"""

from __future__ import annotations

import json
import logging
import math
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx

from .config import EnvironmentalConfig

logger = logging.getLogger(__name__)

USER_AGENT = "barrels-gd-hazards/1.0"
# Both documents are a few kilobytes to a few hundred; refuse anything far larger.
MAX_BYTES = 2_000_000
# Alerts kept per fetch (newest first) and text limits for the stored rows.
MAX_ALERTS = 200
MESSAGE_LIMIT = 2000
HEADLINE_LIMIT = 200
FUTURE_TOLERANCE = timedelta(minutes=5)
SCALES_PATH = "noaa-scales.json"
ALERTS_PATH = "alerts.json"
SITE_URL = "https://www.swpc.noaa.gov/"
URL_PREFIXES = (SITE_URL, "https://services.swpc.noaa.gov/")
SCOPE = "current"
# Lines that carry the one-sentence summary of an alert message.
HEADLINE_STARTS = (
    "WATCH:",
    "WARNING:",
    "ALERT:",
    "SUMMARY:",
    "EXTENDED WARNING:",
    "CONTINUED ALERT:",
    "CANCEL WARNING:",
    "CANCEL WATCH:",
)


class ProviderError(RuntimeError):
    """A SWPC request failed or answered something unusable."""


def safe_url(raw: Any) -> str | None:
    """The URL only when it is on a SWPC host over https, else None."""
    if isinstance(raw, str) and len(raw) <= 500 and raw.startswith(URL_PREFIXES):
        return raw
    return None


def make_client(config: EnvironmentalConfig) -> httpx.AsyncClient:
    """A client with explicit timeouts that ignores proxy and netrc settings."""
    return httpx.AsyncClient(
        timeout=httpx.Timeout(
            config.SWPC_READ_TIMEOUT_SECONDS,
            connect=config.SWPC_CONNECT_TIMEOUT_SECONDS,
        ),
        follow_redirects=False,
        trust_env=False,
        headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
    )


def is_clean(text: str) -> bool:
    """False for a NUL or a lone surrogate: PostgreSQL text cannot store either."""
    if "\x00" in text:
        return False
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def _text(raw: Any, limit: int) -> str | None:
    if not isinstance(raw, str) or not raw or not is_clean(raw):
        return None
    return raw[:limit]


def _level(raw: Any) -> int | None:
    """A scale level 0 to 5 from the string or number SWPC sends, else None."""
    if isinstance(raw, bool):
        return None
    try:
        if isinstance(raw, str):
            raw = float(raw.strip())
        if not isinstance(raw, int | float):
            return None
        value = float(raw)
        if not math.isfinite(value) or value != int(value) or not 0 <= value <= 5:
            return None
        return int(value)
    except OverflowError, ValueError:
        return None


def _utc_naive(text: str) -> datetime:
    """A ``YYYY-MM-DD HH:MM:SS`` UTC stamp as the naive UTC the tables store."""
    parsed = datetime.strptime(f"{text} +0000", "%Y-%m-%d %H:%M:%S %z")
    return parsed.replace(tzinfo=None)


def _moment(date_stamp: Any, time_stamp: Any) -> datetime | None:
    if not isinstance(date_stamp, str) or not isinstance(time_stamp, str):
        return None
    try:
        return _utc_naive(f"{date_stamp} {time_stamp}")
    except ValueError:
        return None


def parse_scales(payload: Any, now: datetime | None = None) -> dict[str, Any]:
    """The current scales as one stored row. Raises when none is usable."""
    current = payload.get("0") if isinstance(payload, dict) else None
    if not isinstance(current, dict):
        raise ProviderError("unexpected SWPC scales payload shape")
    row: dict[str, Any] = {
        "scope": SCOPE,
        "observed_at": _moment(current.get("DateStamp"), current.get("TimeStamp")),
    }
    # An observation time from the future is a clock or feed fault: leave it unset.
    latest = (now or datetime.now(UTC).replace(tzinfo=None)) + FUTURE_TOLERANCE
    if row["observed_at"] is not None and row["observed_at"] > latest:
        row["observed_at"] = None
    found = 0
    for letter, name in (
        ("G", "geomagnetic"),
        ("S", "solar_radiation"),
        ("R", "radio_blackout"),
    ):
        entry = current.get(letter)
        level = _level(entry.get("Scale")) if isinstance(entry, dict) else None
        row[name] = level
        row[f"{name}_text"] = (
            _text(entry.get("Text"), 40)
            if level is not None and isinstance(entry, dict)
            else None
        )
        found += level is not None
    if not found:
        raise ProviderError("SWPC scales payload has no usable scale")
    return row


def _headline(message: str) -> str | None:
    for raw in message.splitlines():
        line = raw.strip()
        if line.startswith(HEADLINE_STARTS):
            return line[:HEADLINE_LIMIT]
    return None


def _alert(item: Any, latest: datetime) -> dict[str, Any] | None:
    if not isinstance(item, dict):
        return None
    product_id, issued, message = (
        item.get("product_id"),
        item.get("issue_datetime"),
        item.get("message"),
    )
    if not isinstance(product_id, str) or not product_id or len(product_id) > 20:
        return None
    if not isinstance(issued, str) or not isinstance(message, str) or not message:
        return None
    if not is_clean(product_id) or not is_clean(message):
        return None
    try:
        issued_at = _utc_naive(issued[:19])
    except ValueError:
        return None
    # An alert from the future is a clock or feed fault: never show it as current.
    if issued_at > latest:
        return None
    return {
        "alert_id": f"{product_id}-{issued_at:%Y%m%dT%H%M%S}",
        "product_id": product_id,
        "issued_at": issued_at,
        "headline": _headline(message),
        "message": message[:MESSAGE_LIMIT],
    }


def parse_alerts(payload: Any, now: datetime | None = None) -> list[dict[str, Any]]:
    """Rows for every usable alert, newest first. Bad items are skipped.

    An alert issued more than ``FUTURE_TOLERANCE`` after ``now`` (naive UTC,
    default the clock) is skipped."""
    if not isinstance(payload, list):
        raise ProviderError("unexpected SWPC alerts payload shape")
    latest = (now or datetime.now(UTC).replace(tzinfo=None)) + FUTURE_TOLERANCE
    rows = {
        r["alert_id"]: r for item in payload if (r := _alert(item, latest)) is not None
    }
    skipped = len(payload) - len(rows)
    if skipped:
        logger.info("SWPC alerts: skipped %d unusable or repeated items", skipped)
    ordered = sorted(rows.values(), key=lambda r: r["issued_at"], reverse=True)
    return ordered[:MAX_ALERTS]


async def _get_json(client: httpx.AsyncClient, url: str) -> Any:
    if safe_url(url) is None:
        raise ProviderError("SWPC base URL is not on a SWPC host")
    body = bytearray()
    try:
        async with client.stream("GET", url) as response:
            if response.status_code != 200:
                raise ProviderError(f"SWPC answered HTTP {response.status_code}")
            async for chunk in response.aiter_bytes():
                body.extend(chunk)
                if len(body) > MAX_BYTES:
                    raise ProviderError("SWPC payload too large")
    except httpx.HTTPError as exc:
        raise ProviderError(f"SWPC request failed: {type(exc).__name__}") from exc
    try:
        return json.loads(bytes(body))
    except (RecursionError, OverflowError, ValueError, TypeError) as exc:
        raise ProviderError("SWPC answered invalid JSON") from exc


async def fetch_space_weather(
    client: httpx.AsyncClient, config: EnvironmentalConfig
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """The current scales row and the alert rows; either failing fails both."""
    base = config.SWPC_BASE_URL.rstrip("/")
    scales = parse_scales(await _get_json(client, f"{base}/{SCALES_PATH}"))
    alerts = parse_alerts(await _get_json(client, f"{base}/{ALERTS_PATH}"))
    return scales, alerts
