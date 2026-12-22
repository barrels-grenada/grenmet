"""What the warning pictures (social card and map) say at the top, and how they fit text."""

from collections.abc import Callable, Iterable, Sequence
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


SEE_FULL = "see the full warning"
# Text is cut to these before it is measured, which keeps drawing time bounded.
MAX_TEXT = 600
MAX_NAMES = 100


def _characters(text: str, measure: Callable[[str], float], width: int) -> int:
    """How many of the first characters of ``text`` fit in ``width``."""
    return longest_that_fits(len(text), lambda n: measure(text[:n]) <= width)


def wrap(text: str, size: int, width: int, count: int) -> list[str] | None:
    """``text`` in at most ``count`` lines of ``width``, or None if too long."""
    if len(text) > count * width // 3:  # far more than fits: not worth measuring
        return None
    measure = font(size).getlength
    lines: list[str] = []
    rest = text
    while rest and len(lines) < count:
        end = _characters(rest, measure, width)
        if end < len(rest) and (space := rest.rfind(" ", 0, end + 1)) > 0:
            end = space
        lines.append(rest[: max(end, 1)].strip())
        rest = rest[max(end, 1) :].strip()
    return None if rest else lines


def text_lines(text: str, size: int, width: int, count: int) -> list[str]:
    """``text`` whole, or as many of its words as fit and where to read the rest."""
    words = " ".join(text[:MAX_TEXT].split()).split(" ")
    if len(text) <= MAX_TEXT:
        lines = wrap(" ".join(words), size, width, count)
        if lines is not None:
            return lines

    def cut(n: int) -> list[str] | None:
        return wrap(f"{' '.join(words[:n])} ({SEE_FULL})".strip(), size, width, count)

    return cut(longest_that_fits(len(words), lambda n: cut(n) is not None)) or []


def area_lines(names: Sequence[str], size: int, width: int, count: int) -> list[str]:
    """Every area by name, or as many as fit and where to find the rest."""
    unique = list(
        dict.fromkeys(
            " ".join(name[:MAX_TEXT].split()) for name in names[:MAX_NAMES] if name
        )
    )
    whole = len(names) <= MAX_NAMES and all(len(name) <= MAX_TEXT for name in names)
    if whole and (lines := wrap("; ".join(unique), size, width, count)) is not None:
        return lines

    def some(n: int) -> list[str] | None:
        text = (
            f"{'; '.join(unique[:n])}; and more areas: {SEE_FULL}."
            if n
            else f"For the areas, {SEE_FULL}."
        )
        return wrap(text, size, width, count)

    return some(longest_that_fits(len(unique), lambda n: some(n) is not None)) or []
