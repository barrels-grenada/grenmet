"""What WMO's public network holds for one station, read from outside (#4756).

The source is a WIS2 Global Replay: the Global Service that keeps about a day of the
notification messages it hears from the Global Brokers, over plain HTTPS and without a
key. A message under the ``cache/`` topic says that a Global Cache, run by another
centre, holds the report. Messages of small reports carry the report itself.

Everything read here is untrusted. Only the one fixed address is asked: links inside a
message are never followed. A source that cannot be read, is behind, or answers only in
part raises ``ReplayError``: "could not look" is never "not there".

The source names the usage policy of the Meteorological Service of Canada as its terms:
https://eccc-msc.github.io/open-data/usage-policy/readme_en (the text is also at
https://github.com/ECCC-MSC/open-data, ``docs/usage-policy``). It asks for a meaningful
User-Agent, for no "no-cache" header, and to be told of 86,400 requests a day or more. One
look is two requests.
"""

import asyncio
import base64
import binascii
import json
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Final

import httpx

ITEMS_URL: Final = (
    "https://wis2-grep.weather.gc.ca/collections/wis2-notification-messages/items"
)
USER_AGENT: Final = "barrels-grenada-verification"
TIMEOUT_SECONDS: Final = 10.0
#: The whole look, both requests: a source that drips bytes cannot hold the job.
LOOK_SECONDS: Final = 40.0
MAX_BYTES: Final = 3_000_000
MAX_MESSAGES: Final = 1000
#: A surface report is a few hundred bytes. Anything larger is not decoded.
MAX_REPORT_BYTES: Final = 20_000
#: The caches announce thousands of messages in this time. None: the source stands still.
FRESH_WITHIN: Final = timedelta(minutes=15)
#: How the topic of an hourly report ends, for every centre.
_SYNOP: Final = ["surface-based-observations", "synop"]


class ReplayError(Exception):
    """The network could not be read; ``reason`` is a fixed word for the log."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True)
class CachedReport:
    """One Global Cache message. ``bufr`` is None when it carries no usable report."""

    observed_at: datetime | None
    bufr: bytes | None
    #: Only when it states no time: it can then be about an hour near this one.
    published_at: datetime | None = None


def make_client() -> httpx.AsyncClient:
    """Ignores proxy and netrc environment settings and never redirects."""
    return httpx.AsyncClient(
        timeout=TIMEOUT_SECONDS,
        follow_redirects=False,
        trust_env=False,
        headers={"User-Agent": USER_AGENT, "Accept": "application/geo+json"},
    )


#: Uncompressed, so ``MAX_BYTES`` counts what arrives.
_AS_IS: Final = {"Accept-Encoding": "identity"}


def _stamp(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


async def _get(client: httpx.AsyncClient, params: dict[str, str]) -> dict[str, Any]:
    body = bytearray()
    try:
        async with client.stream(
            "GET", ITEMS_URL, params=params, headers=_AS_IS
        ) as response:
            if response.status_code != 200:
                raise ReplayError("http_status")
            if response.headers.get("Content-Encoding", "identity") != "identity":
                raise ReplayError("compressed")
            async for chunk in response.aiter_bytes():
                body.extend(chunk)
                if len(body) > MAX_BYTES:
                    raise ReplayError("too_large")
    except httpx.TimeoutException as exc:
        raise ReplayError("timeout") from exc
    except httpx.HTTPError as exc:
        raise ReplayError("http_error") from exc
    try:
        payload = json.loads(body)
    except (ValueError, RecursionError) as exc:
        raise ReplayError("not_json") from exc
    if (
        not isinstance(payload, dict)
        or not isinstance(payload.get("features"), list)
        or type(payload.get("numberMatched")) is not int
    ):
        raise ReplayError("malformed")
    return payload


def _time(value: object) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
        return parsed.astimezone(UTC) if parsed.tzinfo else None
    except ValueError, OverflowError:
        return None


def _bufr(content: object) -> bytes | None:
    if not isinstance(content, dict) or content.get("encoding") != "base64":
        return None
    value = content.get("value")
    if not isinstance(value, str) or len(value) > MAX_REPORT_BYTES * 2:
        return None
    try:
        report = base64.b64decode(value, validate=True)
    except binascii.Error, ValueError:
        return None
    if len(report) > MAX_REPORT_BYTES or not report.startswith(b"BUFR"):
        return None
    return report


def _is_fresh_cache_message(feature: object, now: datetime) -> bool:
    properties = feature.get("properties") if isinstance(feature, dict) else None
    if not isinstance(properties, dict):
        return False
    topic, published = properties.get("topic"), _time(properties.get("pubtime"))
    # Whole seconds, as asked: the source answers with the oldest messages first, and
    # it hears many in one second.
    earliest = now.replace(microsecond=0) - FRESH_WITHIN
    return (
        isinstance(topic, str)
        and topic.startswith("cache/")
        and published is not None
        and earliest <= published <= now
    )


def _is_topic(topic: object) -> bool:
    """Whether it is a WIS2 topic at all: ``cache`` or ``origin``, then the centre."""
    parts = topic.split("/") if isinstance(topic, str) else []
    return (
        len(parts) > 4
        and parts[0] in ("cache", "origin")
        and parts[1:3] == ["a", "wis2"]
        and all(parts)
    )


def _is_cached_synop(topic: object) -> bool:
    """An hourly report that a Global Cache holds, whichever centre published it."""
    parts = topic.split("/") if isinstance(topic, str) else []
    return parts[:1] == ["cache"] and parts[-2:] == _SYNOP


async def cached_reports(
    client: httpx.AsyncClient,
    *,
    wigos_id: str,
    topic: str | None,
    since: datetime,
    now: datetime,
) -> list[CachedReport]:
    """The distinct reports of the station that Global Caches announced since ``since``.

    ``topic`` is the ``cache/`` topic of one centre; None asks for the hourly reports of
    the station from every centre. The answer to that holds its other messages too (the
    METAR, the announcements of the nodes), and they are left out here. Several caches
    announce one report, so equal reports count once. Raises ``ReplayError`` when the
    answer proves nothing.

    Both periods end at a time that moves with ``now``. So each address is a new one, and
    no cache on the way can hand over an older answer. The question about our reports ends
    an hour ahead: a slow clock here, or a fast one there, hides no report.
    """
    try:
        async with asyncio.timeout(LOOK_SECONDS):
            pulse = await _get(
                client,
                {
                    "f": "json",
                    "limit": "20",
                    # A text search; the topics and times of the answer are checked below.
                    # Our own node's announcements would not show that caches are heard.
                    "q": "cache",
                    # The source filters ``datetime`` on the time of publication.
                    "datetime": f"{_stamp(now - FRESH_WITHIN)}/{_stamp(now)}",
                },
            )
            if not any(
                _is_fresh_cache_message(item, now) for item in pulse["features"]
            ):
                raise ReplayError("behind")
            payload = await _get(
                client,
                {
                    "f": "json",
                    "limit": str(MAX_MESSAGES),
                    "wigos_station_identifier": wigos_id,
                    **({} if topic is None else {"topic": topic}),
                    "datetime": f"{_stamp(since)}/{_stamp(now + timedelta(hours=1))}",
                },
            )
    except TimeoutError as exc:
        raise ReplayError("timeout") from exc
    # A negative count is "unknown": the answer may be only a part, or nothing at all.
    if not 0 <= payload["numberMatched"] <= len(payload["features"]):
        raise ReplayError("incomplete")
    found: dict[CachedReport, None] = {}
    for feature in payload["features"]:
        properties = feature.get("properties") if isinstance(feature, dict) else None
        if not isinstance(properties, dict):
            raise ReplayError("malformed")
        # A source that ignores a filter, or names things in another way, proves nothing.
        named = properties.get("topic")
        if (
            topic not in (None, named)
            or properties.get("wigos_station_identifier") != wigos_id
        ):
            raise ReplayError("not_as_asked")
        if topic is None and not _is_topic(named):
            raise ReplayError("not_as_asked")
        if topic is None and not _is_cached_synop(named):
            continue
        observed = _time(properties.get("datetime"))
        published = None if observed else _time(properties.get("pubtime"))
        if topic is None and observed is None and published is None:
            # The source filters on this time, so it cannot be missing.
            raise ReplayError("not_as_asked")
        found[CachedReport(observed, _bufr(properties.get("content")), published)] = (
            None
        )
    return list(found)
