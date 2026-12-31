"""The alerts in force, captured into a forecast when it is saved (#3001, ADR-0077).

``wxproducts`` saves and previews the forecasts; ``forecasts`` knows which CAP
alerts and GMS bulletins are in force. Both are products and products never
import one another, so they meet here: ``forecasts`` registers its capture from
its manifest's ``registrations``; ``wxproducts`` asks this module without knowing
who answers, and renders the stored snapshot with the helpers below.

With no capture registered (forecasts switched off) the answer is "none" and a
forecast is saved without an `advisories` value, like one saved before it existed.
"""

import json
from collections.abc import Awaitable, Callable, Iterable
from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from src.sheet_format import local
from src.utils.timezones import GRENADA

#: Most items kept per list (in force, and "All clear" information).
ITEM_LIMIT = 8

#: The snapshot is stored as one product value, and a value holds this many
#: characters (``wxproducts.schemas.WriteValues``).
SIZE_LIMIT = 12_000

#: Item keys the sheets print that public product responses do not carry.
SHEET_ONLY_KEYS = ("areas", "issuedAt")

#: The strongest first. Colour names follow CAP `awareness_level`.
COLOUR_RANK = {"red": 0, "orange": 1, "yellow": 2, "green": 3, "": 4}

#: ``(CAP session, weather session, time of issue)`` to the JSON summary.
CaptureSource = Callable[
    [AsyncSession | None, AsyncSession | None, datetime | None], Awaitable[str]
]

_capture: CaptureSource | None = None


def register_capture(capture: CaptureSource) -> None:
    """Install the one capture."""
    global _capture
    if _capture is not None and _capture is not capture:
        raise ValueError("Forecasts already have an advisory capture")
    _capture = capture


async def capture(
    cap_session: AsyncSession | None,
    weather_session: AsyncSession | None,
    at: datetime | None = None,
) -> str | None:
    """The JSON snapshot of what is in force, or None with no capture registered."""
    if _capture is None:
        return None
    return await _capture(cap_session, weather_session, at)


def is_all_clear(item: dict[str, Any]) -> bool:
    """A Green bulletin whose notice type is "All clear": information, not an
    alert in effect (owner decision, 30 Oct 2026). At any other level it is
    still an alert. Older snapshots may carry an unstripped notice value."""
    notice = item.get("noticeType")
    return (
        item.get("colour") == "green"
        and isinstance(notice, str)
        and notice.strip() == "All clear"
    )


def item_time(value: str) -> datetime | None:
    """A stored time as an aware datetime. Bulletin times are Grenada local."""
    parsed = local(value)
    if parsed is None or parsed.tzinfo:
        return parsed
    return parsed.replace(tzinfo=GRENADA)


def order(item: dict[str, Any]) -> tuple[int, float]:
    """The strongest first, then the one that starts first."""
    begins = item_time(item.get("validFrom", ""))
    return (
        COLOUR_RANK.get(item.get("colour", ""), len(COLOUR_RANK)),
        begins.timestamp() if begins else float("-inf"),
    )


def most_needed_first[Item: dict[str, Any]](items: Iterable[Item]) -> list[Item]:
    """The order in which a list with too little room takes its items.

    Every red one, then the strongest part of each warning, so that none disappears
    because another has many parts, then the other parts by level.
    """
    seen: set[str] = set()
    ranked = []
    for item in sorted(items, key=order):
        warning = item.get("identifier") or item.get("productId") or ""
        another_part = bool(warning) and warning in seen
        seen.add(warning)
        ranked.append((item.get("colour") != "red", another_part, *order(item), item))
    return [entry[-1] for entry in sorted(ranked, key=lambda entry: entry[:-1])]


def _well_formed(item: object) -> bool:
    return isinstance(item, dict) and all(isinstance(v, str) for v in item.values())


def parse(value: str) -> dict[str, Any]:
    """The stored snapshot, or ``{}`` for a revision without one.

    What is broken is left out and makes the snapshot incomplete, so a reader never
    fails on it and never takes a broken list for an empty one.
    """
    try:
        data = json.loads(value) if value else {}
    except ValueError, RecursionError:
        return {"complete": False, "items": []}
    if data == {}:
        return {}
    if not isinstance(data, dict):
        return {"complete": False, "items": []}
    listed, omitted = data.get("items"), data.get("omitted", 0)
    items = [i for i in listed if _well_formed(i)] if isinstance(listed, list) else []
    counted = type(omitted) is int and omitted >= 0
    whole = isinstance(listed, list) and len(items) == len(listed) and counted
    parsed = data | {
        "complete": data.get("complete") is True and whole,
        "items": items,
    }
    if "omitted" in data and not counted:
        del parsed["omitted"]
    return parsed


def public(value: str) -> str:
    """The stored snapshot as public responses give it: without the sheet keys.

    With alerts left out it is not complete: readers must not take it for all of them.
    """
    data = parse(value)
    if not data:
        return value
    if data.pop("omitted", 0):
        data["complete"] = False
    data["items"] = [
        {k: v for k, v in item.items() if k not in SHEET_ONLY_KEYS}
        for item in data["items"]
    ]
    return json.dumps(data, ensure_ascii=False)
