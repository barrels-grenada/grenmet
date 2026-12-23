"""Aviation Weather Center METARs for an advisory cross-check (#2424).

The AWC data API is free and needs no key. Its terms ask for a custom User-Agent,
limited scope and frequency (it allows 100 requests a minute and at most 400 entries a
query). The worker asks for one station and a few hours every 30 minutes. A failure is
returned as ``AwcFetchError`` for the caller to record; nothing here alerts.

Pure except ``fetch_payload``, which only performs the HTTP GET it is given a client for.
Redirects are never followed.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx

from . import metar
from .config import awc_settings

USER_AGENT = "barrels-grenada-verification"
SOURCE = "aviationweather.gov"
# AWC station id -> the register station that reports it. src/iwxxm/aerodromes.py: 78958
# (Maurice Bishop International, TGPY) is the observing station. TGPZ has no register
# station, so it is not compared.
REGISTER_STATION_FOR: dict[str, str] = {"TGPY": "78958"}
ELEMENTS = ("wind", "visibility", "temperature", "dew_point", "qnh")
MAX_BYTES = 2_000_000

OUTCOME_TIMEOUT = "timeout"
OUTCOME_RATE_LIMITED = "rate_limited"
OUTCOME_HTTP_ERROR = "http_error"
OUTCOME_MALFORMED = "malformed"
# A failure inside this module that is not one of the above (kept as a record).
OUTCOME_INTERNAL_ERROR = "internal_error"

_WIND = re.compile(r"^(VRB|\d{3})(\d{2,3})(?:G(\d{2,3}))?KT$")
_VISIBILITY = re.compile(r"^(\d{4}|CAVOK)$")
_TEMPERATURE = re.compile(r"^(M?\d{2}|//)/(M?\d{2}|//)=?$")
_QNH = re.compile(r"^Q(\d{4}|////)=?$")


class AwcFetchError(Exception):
    """A fetch or parse failure, classified for the failure record."""

    def __init__(self, outcome: str, detail: str = "") -> None:
        super().__init__(f"{outcome}: {detail}")
        self.outcome = outcome
        self.detail = detail[:200]


@dataclass(frozen=True)
class AwcReport:
    hour: datetime  # the UTC hour the report is for
    issued_at: datetime  # AWC reportTime
    raw: str


def make_client() -> httpx.AsyncClient:
    """A client that ignores proxy and netrc environment settings and never redirects."""
    return httpx.AsyncClient(
        timeout=awc_settings.TIMEOUT_SECONDS,
        follow_redirects=False,
        trust_env=False,
        headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
    )


async def fetch_payload(client: httpx.AsyncClient, station: str, hours: int) -> str:
    """The raw JSON text of the METARs for one station (``[]`` when there are none).

    The body is streamed and counted: reading stops, and the request is abandoned, as
    soon as it passes ``MAX_BYTES``, so an oversized response is never held in memory.
    """
    url = f"{awc_settings.BASE_URL}/metar"
    try:
        async with client.stream(
            "GET",
            url,
            params={"ids": station, "format": "json", "hours": hours},
            headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
        ) as response:
            if response.status_code == 429:
                raise AwcFetchError(OUTCOME_RATE_LIMITED, "HTTP 429")
            if response.status_code == 204:
                return "[]"
            if response.status_code != 200:
                raise AwcFetchError(OUTCOME_HTTP_ERROR, f"HTTP {response.status_code}")
            declared = response.headers.get("content-length")
            if (
                declared is not None
                and declared.isdigit()
                and int(declared) > MAX_BYTES
            ):
                raise AwcFetchError(OUTCOME_MALFORMED, "payload too large")
            body = bytearray()
            async for chunk in response.aiter_bytes():
                body.extend(chunk)
                if len(body) > MAX_BYTES:
                    raise AwcFetchError(OUTCOME_MALFORMED, "payload too large")
    except httpx.TimeoutException as exc:
        raise AwcFetchError(OUTCOME_TIMEOUT, type(exc).__name__) from exc
    except httpx.HTTPError as exc:
        raise AwcFetchError(OUTCOME_HTTP_ERROR, type(exc).__name__) from exc
    try:
        return body.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise AwcFetchError(OUTCOME_MALFORMED, "not UTF-8") from exc


def _parse_time(value: object) -> datetime:
    if not isinstance(value, str):
        raise AwcFetchError(OUTCOME_MALFORMED, "reportTime is not text")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            raise AwcFetchError(OUTCOME_MALFORMED, "reportTime has no time zone")
        # Converting an extreme time (year 1 or 9999 at an offset) overflows.
        return parsed.astimezone(UTC)
    except (ValueError, OverflowError, OSError) as exc:
        raise AwcFetchError(OUTCOME_MALFORMED, "reportTime is not a time") from exc


def parse_payload(text: str, station: str) -> list[AwcReport]:
    """Routine METARs for ``station``, one per UTC hour (the first, newest, wins).

    Any failure on untrusted input, including deep nesting (RecursionError) and
    out-of-range times (OverflowError), is returned as ``AwcFetchError``.
    """
    try:
        return _parse(text, station)
    except AwcFetchError:
        raise
    except (RecursionError, OverflowError, ValueError, TypeError, KeyError) as exc:
        raise AwcFetchError(OUTCOME_MALFORMED, type(exc).__name__) from exc


def _parse(text: str, station: str) -> list[AwcReport]:
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        raise AwcFetchError(OUTCOME_MALFORMED, "not JSON") from exc
    if not isinstance(payload, list):
        raise AwcFetchError(OUTCOME_MALFORMED, "not a list")
    reports: dict[datetime, AwcReport] = {}
    for item in payload:
        if not isinstance(item, dict):
            raise AwcFetchError(OUTCOME_MALFORMED, "item is not an object")
        if item.get("icaoId") not in (None, station):
            continue
        if item.get("metarType") not in (None, "METAR"):
            continue
        raw = item.get("rawOb")
        if not isinstance(raw, str) or not raw.strip():
            raise AwcFetchError(OUTCOME_MALFORMED, "rawOb missing")
        issued = _parse_time(item.get("reportTime"))
        hour = issued.replace(minute=0, second=0, microsecond=0)
        reports.setdefault(hour, AwcReport(hour=hour, issued_at=issued, raw=raw))
    return sorted(reports.values(), key=lambda report: report.hour)


def _wind(token: str) -> tuple[str, int, int | None] | None:
    match = _WIND.match(token)
    if match is None:
        return None
    gust = match.group(3)
    return match.group(1), int(match.group(2)), int(gust) if gust else None


def _temperature(value: str) -> int | None:
    if value == "//":
        return None
    return -int(value[1:]) if value.startswith("M") else int(value)


def elements(text: str | None) -> dict[str, Any]:
    """The compared elements of one METAR: wind, visibility, temperature, dew point, QNH.

    Works on the AWC raw text and on the observer's typed METAR. An element that is not
    there (or is ``////``) is None, so it can be reported as a difference.
    """
    out: dict[str, Any] = dict.fromkeys(ELEMENTS)
    if not text:
        return out
    tokens = metar.main_groups(text)
    wind_at = next((i for i, t in enumerate(tokens) if _wind(t) is not None), -1)
    if wind_at >= 0:
        out["wind"] = _wind(tokens[wind_at])
    # Visibility is the first four-digit group after the wind (or anywhere, if no wind).
    for token in tokens[wind_at + 1 :]:
        visibility = _VISIBILITY.match(token)
        if visibility is not None:
            value = visibility.group(1)
            out["visibility"] = value if value == "CAVOK" else int(value)
            break
    for token in tokens:
        temperature = _TEMPERATURE.match(token)
        if temperature is not None:
            out["temperature"] = _temperature(temperature.group(1))
            out["dew_point"] = _temperature(temperature.group(2))
            break
    for token in tokens:
        qnh = _QNH.match(token)
        if qnh is not None:
            out["qnh"] = None if qnh.group(1) == "////" else int(qnh.group(1))
            break
    return out


def differences(gms: dict[str, Any], awc: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Each element that disagrees, with the value each side gave."""
    return {
        name: {"gms": gms[name], "awc": awc[name]}
        for name in ELEMENTS
        if gms[name] != awc[name]
    }
