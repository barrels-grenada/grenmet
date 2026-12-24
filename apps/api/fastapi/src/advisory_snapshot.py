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
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

#: Newest items kept per list (in force, and "All clear" information).
ITEM_LIMIT = 8

#: The snapshot is stored as one product value, and a value holds this many
#: characters (``wxproducts.schemas.WriteValues``).
SIZE_LIMIT = 12_000

#: Item keys the sheets print that public product responses do not carry.
SHEET_ONLY_KEYS = ("areas", "issuedAt", "otherParts")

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


def parse(value: str) -> dict[str, Any]:
    try:
        data = json.loads(value) if value else {}
    except ValueError:
        return {"complete": False, "items": []}
    return data if isinstance(data, dict) else {"complete": False, "items": []}


def public(value: str) -> str:
    """The stored snapshot as public responses give it: without the sheet keys."""
    data = parse(value)
    items = [item for item in data.get("items", []) if isinstance(item, dict)]
    omitted = data.pop("omitted", None)
    if omitted is None and not any(
        key in item for item in items for key in SHEET_ONLY_KEYS
    ):
        return value
    data["items"] = [
        {k: v for k, v in item.items() if k not in SHEET_ONLY_KEYS} for item in items
    ]
    return json.dumps(data, ensure_ascii=False)
