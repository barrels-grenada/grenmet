"""What the warning pictures (social card and map) say, and how they fit text."""

import unicodedata
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path
from typing import Literal

from PIL import ImageFont

from src import warning_sheets as words
from src.utils.timezones import GRENADA

# Noto Sans, already shipped for the PDFs: it has accented letters and dashes.
FONT_FILE = (
    Path(__file__).parents[1] / "hr" / "signatures" / "fonts" / "NotoSans-Regular.ttf"
)

Color = tuple[int, int, int]
#: What has happened to a warning since it was sent.
Standing = Literal["current", "cancelled", "replaced", "ended"]

#: Lowest first.
SEVERITY_ORDER = ("Unknown", "Minor", "Moderate", "Severe", "Extreme")
SEVERITY_COLORS: dict[str, Color] = {
    "Extreme": (153, 0, 0),
    "Severe": (204, 85, 0),
    "Moderate": (191, 144, 0),
    "Minor": (90, 110, 40),
    "Unknown": (60, 60, 60),
}
GREY: Color = (110, 110, 110)

SEE_FULL = "see the full warning"
# Text is cut to these before it is measured, which keeps drawing time bounded.
MAX_TEXT = 600
MAX_NAMES = 100
_MAX_ACCENTS = 2
_SPELLED = {"≥": "at least ", "≤": "at most "}


@dataclass(frozen=True)
class Part:
    """One information block of a warning, as a picture sees it."""

    severity: str
    headline: str
    areas: tuple[str, ...]
    expires: datetime | None = None
    all_clear: bool = False
    event: str = ""
    expected_from: datetime | None = None


@dataclass(frozen=True)
class Summary:
    """The words and colour of a warning picture. Every text is already clean."""

    title: str
    color: Color
    headline: str
    #: When the most severe part ends; None when it says none, or is withdrawn.
    until: datetime | None
    #: The areas the title is true of.
    areas: tuple[str, ...]
    #: Areas at a lower level, most severe first, each group with its level.
    others: tuple[tuple[str, tuple[str, ...]], ...]
    #: Characters were left out, so the picture must send the reader on.
    incomplete: bool
    withdrawal: str = ""
    expected_from: datetime | None = None


def severity_rank(severity: str) -> int:
    return SEVERITY_ORDER.index(severity) if severity in SEVERITY_ORDER else 0


@lru_cache(maxsize=32)
def font(size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(FONT_FILE, size)


@lru_cache(maxsize=4096)
def _drawable(char: str) -> bool:
    """False when the font would draw its missing-character box."""
    face = font(20)
    mask, box = face.getmask(char), face.getmask("\uffff")
    return (mask.size, bytes(mask)) != (box.size, bytes(box))


def clean(text: object, limit: int = MAX_TEXT) -> tuple[str, bool]:
    """``text`` as one drawable line of at most ``limit``, and whether any was lost.

    Control and direction characters go, stacked accents are limited, and a
    character the font does not have is left out rather than drawn as a box.
    """
    raw = str(text or "")
    lost = len(raw) > limit
    kept: list[str] = []
    accents = 0
    for char in unicodedata.normalize("NFC", raw[:limit]):
        for new in _SPELLED.get(char, char):
            category = unicodedata.category(new)
            if category.startswith("M"):
                accents += 1
                if accents <= _MAX_ACCENTS:
                    kept.append(new)
                continue
            if new.isspace():
                kept.append(" ")
            elif category.startswith("C"):
                continue
            elif _drawable(new):
                kept.append(new)
            else:
                lost = True
            accents = 0
    return " ".join("".join(kept).split()), lost


def _names(parts: Sequence[Part], taken: set[str]) -> tuple[tuple[str, ...], bool]:
    """The area names of ``parts`` not already listed at a higher level."""
    names: list[str] = []
    lost = False
    for part in parts:
        for raw in part.areas:
            name, cut = clean(raw)
            lost = lost or cut
            if name and name not in taken:
                # Taken even when the list is full, so that an area left off it
                # is never listed under a lower level.
                taken.add(name)
                if len(names) <= MAX_NAMES:  # one over: the list reads as cut
                    names.append(name)
    return tuple(names), lost


def _lower_levels(
    live: Sequence[Part], cleared: Sequence[Part], taken: set[str]
) -> tuple[list[tuple[str, tuple[str, ...]]], bool]:
    groups = [
        (level.upper(), [p for p in live if p.severity == level])
        for level in reversed(SEVERITY_ORDER)
    ]
    others: list[tuple[str, tuple[str, ...]]] = []
    lost = False
    for label, parts in [*groups, ("ALL CLEAR", list(cleared))]:
        names, cut = _names(parts, taken)
        lost = lost or cut
        if names:
            others.append((label, names))
    return others, lost


def in_force(expires: datetime | None, now: datetime) -> bool:
    """Whether a part with this end time still applies at ``now``."""
    return expires is None or _utc(expires) > _utc(now)


def summarise(
    parts: Sequence[Part],
    message_type: str,
    standing: Standing = "current",
    *,
    now: datetime,
    own_label: str | None = None,
) -> Summary:
    """What a picture of this warning must say.

    A cancelled, replaced or ended warning is grey and never shows an alert title.
    Otherwise the title, colour, headline and end time are those of the most
    severe block, only its areas stand under the title, and the areas of other
    blocks are listed with their own level. All Clear blocks do not set the level.
    A part that has ended by ``now`` is left out; when all have, it says ENDED.
    """
    if standing == "current" and message_type != "Cancel" and parts:
        remaining = [part for part in parts if in_force(part.expires, now)]
        if remaining:
            parts = remaining
        else:
            standing = "ended"
    ordered = sorted(parts, key=lambda part: -severity_rank(part.severity))
    live = [part for part in ordered if not part.all_clear]
    top = ordered
    until = None
    levels = False
    withdrawal = ""
    if message_type == "Cancel" or standing == "cancelled":
        # An authored Cancel describes its references, not its own response types.
        withdrawal = (
            own_label
            if own_label is not None
            else words.withdrawal_label(p.all_clear for p in ordered)
        )
        title, color = withdrawal.upper() or "CANCELLED", GREY
    elif standing == "replaced":
        title, color = "REPLACED. See the latest warning.", GREY
    elif standing == "ended":
        title, color = "ENDED", GREY
    elif not live:
        title, color = ("ALL CLEAR" if ordered else "ALERT"), GREY
    else:
        levels = True
        rank = severity_rank(live[0].severity)
        level = SEVERITY_ORDER[rank]
        top = [part for part in live if severity_rank(part.severity) == rank]
        title = "ALERT" if rank == 0 else f"{level.upper()} ALERT"
        if message_type == "Update":
            title = f"UPDATED: {title}"
        color = SEVERITY_COLORS[level]
        ends = [_utc(part.expires) for part in top if part.expires]
        until = max(ends) if len(ends) == len(top) else None
    taken: set[str] = set()
    areas, lost = _names(top, taken)
    others: list[tuple[str, tuple[str, ...]]] = []
    if levels:
        cleared = [part for part in ordered if part.all_clear]
        others, cut = _lower_levels(live, cleared, taken)
        lost = lost or cut
    text = top[0].headline if top else ""
    if withdrawal and own_label is None:
        text = "; ".join(
            dict.fromkeys(
                f"{words.WITHDRAWN if p.all_clear else 'Cancelled'}: {p.event}"
                + (f" for {', '.join(p.areas)}" if p.areas else "")
                if withdrawal == words.MIXED
                else p.event
                for p in ordered
            )
        )
    headline, cut = clean(text)
    if levels and len({part.headline for part in top}) > 1:
        headline = f"{headline} ({SEE_FULL})"  # another hazard at the same level
    return Summary(
        title=title,
        color=color,
        headline=headline,
        until=until,
        areas=areas,
        others=tuple(others),
        incomplete=lost or cut,
        withdrawal=withdrawal,
        expected_from=top[0].expected_from
        if levels and len({part.expected_from for part in top}) == 1
        else None,
    )


def _utc(moment: datetime) -> datetime:
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


def when(moment: datetime) -> str:
    """A stored time (naive means UTC) as people in Grenada read it."""
    try:
        local = _utc(moment).astimezone(GRENADA)
    except OverflowError:  # the first or last hours a date can hold
        return "a date given in the full warning"
    half = "am" if local.hour < 12 else "pm"
    hour = local.hour % 12 or 12
    return f"{local.day} {local:%b %Y}, {hour}:{local:%M} {half}"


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


def characters_that_fit(text: str, size: int, width: int) -> int:
    measure = font(size).getlength
    return longest_that_fits(len(text), lambda n: measure(text[:n]) <= width)


def wrap(text: str, size: int, width: int, count: int) -> list[str] | None:
    """``text`` in at most ``count`` lines of ``width``, or None if too long."""
    if len(text) > count * width // 3:  # far more than fits: not worth measuring
        return None
    lines: list[str] = []
    rest = text
    while rest and len(lines) < count:
        end = characters_that_fit(rest, size, width)
        if end < len(rest) and (space := rest.rfind(" ", 0, end + 1)) > 0:
            end = space
        lines.append(rest[: max(end, 1)].strip())
        rest = rest[max(end, 1) :].strip()
    return None if rest else lines


def text_lines(text: str, size: int, width: int, count: int) -> list[str]:
    """``text`` whole, or as many of its words as fit and where to read the rest."""
    if len(text) <= MAX_TEXT:
        lines = wrap(text, size, width, count)
        if lines is not None:
            return lines
    words = text[:MAX_TEXT].split(" ")

    def cut(n: int) -> list[str] | None:
        return wrap(f"{' '.join(words[:n])} ({SEE_FULL})".strip(), size, width, count)

    return cut(longest_that_fits(len(words), lambda n: cut(n) is not None)) or []


def area_lines(names: Sequence[str], size: int, width: int, count: int) -> list[str]:
    """Every area by name, or as many as fit and where to find the rest."""
    shown = names[:MAX_NAMES]
    if len(names) <= MAX_NAMES:
        lines = wrap("; ".join(shown), size, width, count)
        if lines is not None:
            return lines

    def some(n: int) -> list[str] | None:
        text = (
            f"{'; '.join(shown[:n])}; and more areas: {SEE_FULL}."
            if n
            else f"For the areas, {SEE_FULL}."
        )
        return wrap(text, size, width, count)

    return some(longest_that_fits(len(shown), lambda n: some(n) is not None)) or []


def other_lines(
    others: Sequence[tuple[str, Sequence[str]]], size: int, width: int, count: int
) -> list[str]:
    """The lower levels and where they are, whole, or only that there are some."""
    if not others:
        return []
    if all(len(names) <= MAX_NAMES for _, names in others):
        groups = (f"{level} in {', '.join(names)}" for level, names in others)
        lines = wrap(f"Also: {'; '.join(groups)}", size, width, count)
        if lines is not None:
            return lines
    short = f"Other areas are at a lower level. {SEE_FULL.capitalize()}."
    return wrap(short, size, width, count) or []
