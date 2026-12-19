"""Typed-value helpers shared by the weather product rules (#3001).

Product-free: read a number or a local time out of form text. Lives in the kernel
so a product module (``climate_bulletins``) can validate its own kind without
importing wxproducts.
"""

import math
import re
from datetime import datetime
from typing import Literal

from src.utils.timezones import GRENADA

ProductKind = Literal[
    "morning",
    "midday",
    "evening",
    "outlook",
    "marine-forecast",
    "climate-bulletin",
    "cyclone",
    "marine",
    "flood",
    "thunderstorm",
    "wind",
    "heat",
    "dust",
    "coastal",
    "tsunami",
]
# The land forecasts issued once a day, with their Grenada issue hour.
ISSUE_HOURS = {"morning": 7, "midday": 12, "evening": 18}


def local_time(value: str) -> datetime:
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}", value):
        raise ValueError("Invalid local time")
    return datetime.fromisoformat(value).replace(tzinfo=GRENADA)


def number(value: str) -> float:
    try:
        cleaned = value.strip()
        if not cleaned:
            return 0
        if re.fullmatch(r"0[xX][0-9a-fA-F]+|0[bB][01]+|0[oO][0-7]+", cleaned):
            return float(int(cleaned, 0))
        if not re.fullmatch(
            r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?", cleaned
        ):
            return math.nan
        return float(cleaned)
    except ValueError, OverflowError:
        return math.nan


def optional_number(values: dict[str, str], key: str) -> float | None:
    raw = values.get(key, "").strip()
    if not raw:
        return None
    parsed = number(raw)
    return parsed if math.isfinite(parsed) else None


def exceeds(pair: list[float | None]) -> bool:
    """True when both ends of a from/to pair are set and from is above to."""
    low, high = pair
    return low is not None and high is not None and low > high


def period_values(values: dict[str, str], prefix: str) -> dict[str, str]:
    """One outlook day's values with the prefix dropped (`day1Max` becomes `max`)."""
    if not prefix:
        return values
    return {
        key[len(prefix)].lower() + key[len(prefix) + 1 :]: value
        for key, value in values.items()
        if key.startswith(prefix) and len(key) > len(prefix)
    }
