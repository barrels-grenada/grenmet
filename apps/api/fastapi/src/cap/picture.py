"""What the warning pictures (social card and map) say at the top, and how they fit text."""

from collections.abc import Callable, Iterable
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from PIL import ImageFont

# Noto Sans, already shipped for the PDFs: it has accented letters and dashes.
FONT_FILE = (
    Path(__file__).parents[1] / "hr" / "signatures" / "fonts" / "NotoSans-Regular.ttf"
)

Color = tuple[int, int, int]

#: Lowest first.
SEVERITY_ORDER = ("Unknown", "Minor", "Moderate", "Severe", "Extreme")
SEVERITY_COLORS: dict[str, Color] = {
    "Extreme": (153, 0, 0),
    "Severe": (204, 85, 0),
    "Moderate": (191, 144, 0),
    "Minor": (90, 110, 40),
    "Unknown": (60, 60, 60),
}
CANCELLED_COLOR: Color = (110, 110, 110)


@dataclass(frozen=True)
class Heading:
    title: str
    color: Color
    cancelled: bool


def severity_rank(severity: str) -> int:
    return SEVERITY_ORDER.index(severity) if severity in SEVERITY_ORDER else 0


def heading(severities: Iterable[str], message_type: str) -> Heading:
    """The title and colour of a warning picture.

    A cancellation never shows an alert title or a severity colour. Otherwise the
    highest severity of any information block wins, and an update says so.
    """
    if message_type == "Cancel":
        return Heading("CANCELLED", CANCELLED_COLOR, cancelled=True)
    highest = SEVERITY_ORDER[max(map(severity_rank, severities), default=0)]
    title = "ALERT" if highest == "Unknown" else f"{highest.upper()} ALERT"
    if message_type == "Update":
        title = f"UPDATED: {title}"
    return Heading(title, SEVERITY_COLORS[highest], cancelled=False)


@lru_cache(maxsize=32)
def font(size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(FONT_FILE, size)


def longest_that_fits(count: int, fits: Callable[[int], bool]) -> int:
    """The largest ``n`` up to ``count`` for which ``fits(n)`` holds, found by halving."""
    low, high = 0, count
    while low < high:
        middle = (low + high + 1) // 2
        if fits(middle):
            low = middle
        else:
            high = middle - 1
    return low
