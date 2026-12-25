"""The report in force in each five minute slot, and where conditions varied.

A slot is counted from the Unix epoch, so reports and forecasts share one scale.
"""

from bisect import bisect_right
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime
from enum import Enum

from .conditions import NOTHING, Conditions, TafPhenomenon, scored_weather

SLOT_SECONDS = 300
SLOTS_PER_HOUR = 12

#: A report stays in force until the next one, up to this gap (65 minutes, so an
#: hourly METAR a few minutes late leaves no hole).
HOLD = 13
#: Across a longer gap each side covers at most this much (90 minutes) and the
#: middle is left unobserved.
REACH = 18

#: Conditions vary enough for a TEMPO when they change twice within three hours.
VARIABILITY_WINDOW = 3 * SLOTS_PER_HOUR
SPEED_CHANGE_KT = 7
GUST_CHANGE_KT = 9
DIRECTION_CHANGE_DEG = 30
#: A direction shift between two winds this light is not a change.
LIGHT_WIND_KT = 9
#: Ceilings from this category up are all VFR; moves among them are not a change.
VFR_CEILING = 6


class Element(str, Enum):
    """What is checked for variability, each on its own."""

    CEILING = "ceiling"
    VISIBILITY = "visibility"
    WIND_SPEED = "wind_speed"
    WIND_DIRECTION = "wind_direction"
    GUST = "gust"
    THUNDERSTORM = "thunderstorm"
    RAIN = "rain"
    OBSCURATION = "obscuration"


WEATHER_ELEMENTS = {
    TafPhenomenon.THUNDERSTORM: Element.THUNDERSTORM,
    TafPhenomenon.RAIN: Element.RAIN,
    TafPhenomenon.OBSCURATION: Element.OBSCURATION,
}


def slot_of(moment: datetime) -> int:
    """The slot nearest a time (aware)."""
    return (int(moment.timestamp()) + SLOT_SECONDS // 2) // SLOT_SECONDS


def direction_gap(a: int, b: int) -> int:
    gap = abs(a - b) % 360
    return min(gap, 360 - gap)


@dataclass(frozen=True)
class Timeline:
    #: Slot to the conditions in force; a slot that is missing was not observed.
    observed: dict[int, Conditions]
    #: Element to the slots where it varied enough to justify a TEMPO group.
    varied: dict[Element, frozenset[int]]


def _changes(before: Conditions, after: Conditions) -> Iterable[Element]:
    if (
        before.ceiling is not None
        and after.ceiling is not None
        and min(before.ceiling, VFR_CEILING) != min(after.ceiling, VFR_CEILING)
    ):
        yield Element.CEILING
    if (
        before.visibility is not None
        and after.visibility is not None
        and before.visibility != after.visibility
    ):
        yield Element.VISIBILITY
    if before.weather is not None and after.weather is not None:
        moved = scored_weather(before.weather, before.visibility) ^ scored_weather(
            after.weather, after.visibility
        )
        for phenomenon in moved:
            yield WEATHER_ELEMENTS[phenomenon]
    a, b = before.wind, after.wind
    if a is None or b is None:
        return
    if abs(a.speed - b.speed) > SPEED_CHANGE_KT:
        yield Element.WIND_SPEED
    if (
        a.direction is not None
        and b.direction is not None
        and max(a.speed, b.speed) >= LIGHT_WIND_KT
        and direction_gap(a.direction, b.direction) > DIRECTION_CHANGE_DEG
    ):
        yield Element.WIND_DIRECTION
    if (a.gust is None) != (b.gust is None) or (
        a.gust is not None
        and b.gust is not None
        and abs(a.gust - b.gust) > GUST_CHANGE_KT
    ):
        yield Element.GUST


def _varied(changes: list[int]) -> frozenset[int]:
    """Slots around two or more changes (in time order) that fall within the window.

    The stretch runs from the first to the last of them, widened on each side by
    half its length: a shower that lowers the ceiling for an hour justifies a TEMPO
    for a while before and after it."""
    slots: set[int] = set()
    for first in changes:
        last = changes[bisect_right(changes, first + VARIABILITY_WINDOW) - 1]
        if last > first:
            half = (last - first) // 2
            slots.update(range(first - half, last + half))
    return frozenset(slots)


def build(reports: Iterable[tuple[datetime, Conditions]]) -> Timeline:
    """The timeline of a series of reports. Of two in one slot the later given wins.

    A report that says nothing ends the one before it and leaves its time unobserved."""
    at = {slot_of(moment): conditions for moment, conditions in reports}
    slots = sorted(at)
    observed: dict[int, Conditions] = {}
    # The last report has none after it; with no reports there is nothing to pair.
    for slot, following in zip(slots, [*slots[1:], None], strict=False):
        gap = HOLD if following is None else following - slot
        if gap <= HOLD:
            observed.update(dict.fromkeys(range(slot, slot + gap), at[slot]))
            continue
        assert following is not None
        ahead = min(REACH, (gap + 1) // 2)
        behind = min(REACH, gap - ahead)
        observed.update(dict.fromkeys(range(slot, slot + ahead), at[slot]))
        observed.update(
            dict.fromkeys(range(following - behind, following), at[following])
        )
    observed = {slot: seen for slot, seen in observed.items() if seen != NOTHING}
    changes: dict[Element, list[int]] = {element: [] for element in Element}
    for slot in sorted(observed):
        before = observed.get(slot - 1)
        after = observed[slot]
        if before is not None and before is not after:
            for element in _changes(before, after):
                changes[element].append(slot)
    return Timeline(observed, {e: _varied(found) for e, found in changes.items()})
