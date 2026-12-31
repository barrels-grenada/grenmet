"""ICAO's "operationally desirable accuracy" of a TAF (#4102).

ICAO names a range for each element and the share of cases that should fall inside it
(Annex 3 Attachment B, now in PANS-MET). How that is applied to a real TAF follows the
Hong Kong Observatory's published method (Technical Note 105): time in range over time
verified, with its rule for temporary groups. Where this differs from it is listed in
``docs/operations/taf-verification.md``.
"""

from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from enum import Enum

from .conditions import Conditions, Exact, Group, Wind
from .groups import Overlay
from .timeline import direction_gap

DIRECTION_WITHIN_DEG = 20
#: Direction is verified when the observed wind is stronger than this.
DIRECTION_ABOVE_KT = 5
SPEED_WITHIN_KT = 5
#: Up to this forecast visibility the range is a distance, above it a share.
VISIBILITY_NEAR_M = 800
VISIBILITY_NEAR_WITHIN_M = 200
#: Cloud is compared by amount below this, and by BKN or OVC from here up.
LOW_CLOUD_FT = 1500
#: Cloud from here up is of no operational significance, and a TAF leaves it out.
SIGNIFICANT_CLOUD_FT = 5000
#: Up to this forecast height the range is a distance, above it a share.
HEIGHT_NEAR_FT = 1000
HEIGHT_NEAR_WITHIN_FT = 100
#: 30 percent either way, in tenths.
SHARE_LOW, SHARE_HIGH = 7, 13
_BROKEN = 3


class AccuracyElement(str, Enum):
    WIND_DIRECTION = "wind_direction"
    WIND_SPEED = "wind_speed"
    VISIBILITY = "visibility"
    #: Moderate or heavy precipitation, or a thunderstorm; light rain is not counted.
    PRECIPITATION = "precipitation"
    CLOUD_AMOUNT = "cloud_amount"
    CLOUD_HEIGHT = "cloud_height"


#: Share of the time that should be in range.
MINIMUM: dict[AccuracyElement, float] = {
    AccuracyElement.WIND_DIRECTION: 0.8,
    AccuracyElement.WIND_SPEED: 0.8,
    AccuracyElement.VISIBILITY: 0.8,
    AccuracyElement.PRECIPITATION: 0.8,
    AccuracyElement.CLOUD_AMOUNT: 0.7,
    AccuracyElement.CLOUD_HEIGHT: 0.7,
}


@dataclass
class Within:
    #: Slots verified, and those in range. The rule for temporary groups gives parts
    #: of a slot.
    slots: int = 0
    right: float = 0.0


@dataclass
class Accuracy:
    elements: dict[AccuracyElement, Within] = field(
        default_factory=lambda: {e: Within() for e in AccuracyElement}
    )


# --- one forecast value against one observed value ----------------------------------
#
# True or False: in range or not. None: nothing to verify.


def _direction(seen: Wind | None, called: Wind | None) -> bool | None:
    if (
        seen is None
        or called is None
        or seen.direction is None
        or called.direction is None
        or seen.speed <= DIRECTION_ABOVE_KT
    ):
        return None
    return direction_gap(seen.direction, called.direction) <= DIRECTION_WITHIN_DEG


def _speed(seen: Wind | None, called: Wind | None) -> bool | None:
    if seen is None or called is None:
        return None
    return abs(seen.speed - called.speed) <= SPEED_WITHIN_KT


def _step(metres: int) -> int:
    """The step in which a visibility is written."""
    if metres < 800:
        return 50
    return 100 if metres < 5000 else 1000


def visibility_range(called: int) -> tuple[int, int]:
    """Lowest and highest observed visibility that suit a forecast one, in metres.

    A share is widened to the next value that can be written, so that one forecast
    can stand for the whole band between two limits (2200 m: 1500 to 2900 m)."""
    if called <= VISIBILITY_NEAR_M:
        return called - VISIBILITY_NEAR_WITHIN_M, called + VISIBILITY_NEAR_WITHIN_M
    low = called * SHARE_LOW // 10
    high = -(-called * SHARE_HIGH // 10)
    return low - low % _step(low), high + -high % _step(high)


def _visibility(seen: int | None, called: int | None) -> bool | None:
    if seen is None or called is None:
        return None
    low, high = visibility_range(called)
    return low <= seen <= high


def _greatest(layers: Iterable[tuple[int, int]], low: int, high: int) -> int:
    return max((amount for amount, feet in layers if low <= feet < high), default=0)


def _cloud_amount(
    seen: tuple[tuple[int, int], ...] | None,
    called: tuple[tuple[int, int], ...] | None,
) -> bool | None:
    """Below 1500 ft one category apart at most, and above it BKN or OVC on both sides
    or on neither."""
    if seen is None or called is None:
        return None
    low = [_greatest(layers, 0, LOW_CLOUD_FT) for layers in (seen, called)]
    above = [
        _greatest(layers, LOW_CLOUD_FT, SIGNIFICANT_CLOUD_FT) >= _BROKEN
        for layers in (seen, called)
    ]
    return abs(low[0] - low[1]) <= 1 and above[0] == above[1]


def _ceiling(layers: tuple[tuple[int, int], ...] | None) -> int | None:
    return min((ft for amount, ft in layers or () if amount >= _BROKEN), default=None)


def _cloud_height(
    seen: tuple[tuple[int, int], ...] | None,
    called: tuple[tuple[int, int], ...] | None,
) -> bool | None:
    """Verified only while BKN or OVC is both forecast and observed."""
    was, said = _ceiling(seen), _ceiling(called)
    if was is None or said is None or min(was, said) >= SIGNIFICANT_CLOUD_FT:
        return None
    if said <= HEIGHT_NEAR_FT:
        return abs(was - said) <= HEIGHT_NEAR_WITHIN_FT
    return said * SHARE_LOW <= was * 10 <= said * SHARE_HIGH


def _same(seen: bool | None, called: bool | None) -> bool | None:
    return None if seen is None or called is None else seen == called


_Stated = Conditions | Group
_CHECKS: dict[AccuracyElement, Callable[[_Stated, _Stated], bool | None]] = {
    AccuracyElement.WIND_DIRECTION: lambda s, f: _direction(s.wind, f.wind),
    AccuracyElement.WIND_SPEED: lambda s, f: _speed(s.wind, f.wind),
    AccuracyElement.VISIBILITY: lambda s, f: _visibility(
        s.exact.visibility_m, f.exact.visibility_m
    ),
    AccuracyElement.PRECIPITATION: lambda s, f: _same(
        s.exact.precipitation, f.exact.precipitation
    ),
    AccuracyElement.CLOUD_AMOUNT: lambda s, f: _cloud_amount(
        s.exact.layers, f.exact.layers
    ),
    AccuracyElement.CLOUD_HEIGHT: lambda s, f: _cloud_height(
        s.exact.layers, f.exact.layers
    ),
}


# --- a whole TAF --------------------------------------------------------------------


@dataclass
class _GroupTime:
    """The slots of one temporary group for one element."""

    #: The group's period, as far as reports cover it.
    period: int = 0
    #: Those of them in which the element can be verified: of a cloud height, only
    #: while there is a ceiling.
    slots: int = 0
    main_right: int = 0
    group_judged: int = 0
    group_right: int = 0
    only_group_right: int = 0

    def credit(self) -> float:
        """Slots in range. A temporary change fills less than half of its period, so
        the group earns no more than that; one that never came costs a third of it."""
        if self.group_judged and not self.group_right:
            return max(0.0, self.main_right - self.period / 3)
        return self.main_right + min(self.period / 2, self.only_group_right)


def measure(
    into: Accuracy,
    prevailing: Sequence[tuple[int, Conditions]],
    temporary: Sequence[Overlay],
    observed: Mapping[int, Conditions],
    *,
    first: int,
    last: int,
) -> None:
    """Add one TAF. ``temporary`` holds, in the order written, its TEMPO and PROB groups
    and, while the change is under way, its BECMG groups. ``first`` to ``last``
    (exclusive) are its slots."""
    changes = sorted(temporary, key=lambda group: group.start)
    for element, check in _CHECKS.items():
        total = into.elements[element]
        times: dict[int, _GroupTime] = {}
        step = 0
        for slot in range(prevailing[0][0], last):
            while step + 1 < len(prevailing) and prevailing[step + 1][0] <= slot:
                step += 1
            seen = observed.get(slot)
            if slot < first or seen is None:
                continue
            main = check(seen, prevailing[step][1])
            # Of two groups that state the element at once, the one that began first
            # counts, and of one start the one written first.
            index = next(
                (
                    i
                    for i, group in enumerate(changes)
                    if group.start <= slot < group.end and states(element, group.group)
                ),
                None,
            )
            if index is None:
                if main is not None:
                    total.slots += 1
                    total.right += main
                continue
            if element is AccuracyElement.PRECIPITATION and (
                changes[index].group.weather_unknown
            ):
                continue
            time = times.setdefault(index, _GroupTime())
            time.period += 1
            called = check(seen, changes[index].group)
            if main is None and called is None:
                continue
            time.slots += 1
            time.main_right += bool(main)
            time.group_judged += called is not None
            time.group_right += bool(called)
            time.only_group_right += bool(called) and not main
        for time in times.values():
            total.slots += time.slots
            total.right += time.credit()


def comparable(element: AccuracyElement, seen: Conditions, called: Conditions) -> bool:
    """Whether there is something to verify."""
    return _CHECKS[element](seen, called) is not None


def states(element: AccuracyElement, group: Group) -> bool:
    """Whether a group says something about an element."""
    exact: Exact = group.exact
    if element in (AccuracyElement.WIND_DIRECTION, AccuracyElement.WIND_SPEED):
        return group.wind is not None
    if element is AccuracyElement.VISIBILITY:
        return exact.visibility_m is not None
    if element is AccuracyElement.PRECIPITATION:
        return exact.precipitation is not None or group.weather_unknown
    return exact.layers is not None
