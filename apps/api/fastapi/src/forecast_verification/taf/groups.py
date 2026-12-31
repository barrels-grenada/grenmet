"""Which forecast counts while a TEMPO or PROB group is in force, and how it fared.

Two forecasts are then valid at once. For each element on its own:

- **TEMPO, conditions varied enough** to justify it: whichever of the two is closer
  to what was observed counts.
- **TEMPO, conditions did not vary:** the worse of the two counts, because that is
  what the pilot had to plan for.
- **PROB:** the worse of the two counts, always.

"Worse" is a lower ceiling or visibility, a stronger wind or gust, or weather.
"""

from dataclasses import dataclass, field, replace
from enum import Enum

from .conditions import (
    Conditions,
    Group,
    TafPhenomenon,
    Wind,
    scored_weather,
)
from .timeline import (
    VFR_CEILING,
    WEATHER_ELEMENTS,
    Element,
    Timeline,
    direction_gap,
)

#: A forecast wind direction this close to the observed one is right.
DIRECTION_HIT_DEG = 30
#: A forecast speed (gust) within less than this of the observed one is right.
SPEED_HIT_KT = 8
GUST_HIT_KT = 10

#: Observed category to the neighbour that counts as closer when the two forecasts
#: miss by one category on either side. The manual is silent; these are the choices of
#: the 2007 workbook. Mostly the neighbour in the same flight category; where neither
#: is, the lower ceiling but the higher visibility.
CEILING_TIES = {2: 1, 3: 2, 4: 5, 5: 4, 6: 7, 7: 6}
VISIBILITY_TIES = {2: 1, 3: 4, 4: 3, 5: 6}


class TafGroupElement(str, Enum):
    CEILING = "ceiling"
    VISIBILITY = "visibility"
    WEATHER = "weather"
    WIND = "wind"
    GUST = "gust"


@dataclass
class TempoTally:
    """Slots a TEMPO group spoke for one element, by how it turned out.

    ``justified + should_be_prevailing + benign + hurt == slots``."""

    slots: int = 0
    justified: int = 0
    #: Of ``justified``: the TEMPO forecast was the closer one and right, or only closer.
    hits: int = 0
    improved: int = 0
    #: Conditions did not vary and the TEMPO forecast was closer all the same.
    should_be_prevailing: int = 0
    #: Conditions did not vary; TEMPO was no closer and promised better conditions.
    benign: int = 0
    #: Conditions did not vary; TEMPO was no closer and made the pilot plan for worse.
    hurt: int = 0
    #: Too few TAFs stand behind ``justified`` to show how those slots turned out.
    few_justified: bool = False

    def settle(self, *, justified: bool, closer: bool, hit: bool, worse: bool) -> bool:
        """Count one slot; ``True`` when the TEMPO forecast is the one that counts."""
        self.slots += 1
        if justified:
            self.justified += 1
            if closer and hit:
                self.hits += 1
            elif closer:
                self.improved += 1
            return closer
        if closer:
            self.should_be_prevailing += 1
        elif worse:
            self.hurt += 1
        else:
            self.benign += 1
        return worse


@dataclass
class ProbTally:
    """Slots a PROB group spoke for one element other than weather."""

    slots: int = 0
    verified: int = 0
    #: Of ``slots``: the weather the group names was observed.
    with_weather: int = 0
    verified_with_weather: int = 0
    improved: int = 0
    hurt: int = 0
    #: Too few TAFs stand behind ``with_weather`` to show how often it was verified.
    few_with_weather: bool = False

    def settle(
        self, *, worse: bool, closer: int, hit: bool, weather_seen: bool
    ) -> bool:
        """Count one slot; ``True`` when the PROB forecast is the one that counts."""
        self.slots += 1
        self.with_weather += weather_seen
        if not worse:
            return False
        self.verified += hit
        self.verified_with_weather += hit and weather_seen
        self.improved += closer > 0
        self.hurt += closer < 0
        return True


@dataclass
class ProbWeatherTally:
    slots: int = 0
    verified: int = 0


@dataclass
class GroupTallies:
    tempo: dict[TafGroupElement, TempoTally] = field(
        default_factory=lambda: {e: TempoTally() for e in TafGroupElement}
    )
    prob: dict[TafGroupElement, ProbTally] = field(
        default_factory=lambda: {
            e: ProbTally() for e in TafGroupElement if e is not TafGroupElement.WEATHER
        }
    )
    prob_weather: dict[TafPhenomenon, ProbWeatherTally] = field(
        default_factory=lambda: {p: ProbWeatherTally() for p in TafPhenomenon}
    )


@dataclass(frozen=True)
class Overlay:
    """A TEMPO or PROB group, or a BECMG group while its change is under way, over the
    slots ``start`` to ``end`` (exclusive)."""

    start: int
    end: int
    probability: bool
    group: Group
    becoming: bool = False


def closer_category(
    observed: int, candidate: int, current: int, ties: dict[int, int]
) -> int:
    """1 when ``candidate`` is the closer forecast, -1 when ``current`` is, else 0."""
    a, b = abs(observed - candidate), abs(observed - current)
    if a == b == 1 and candidate != current:
        return 1 if ties[observed] == candidate else -1
    return (a < b) - (a > b)


def _closer_value(observed: int, candidate: int, current: int) -> int:
    a, b = abs(observed - candidate), abs(observed - current)
    return (a < b) - (a > b)


def _closer_gust(
    observed: int | None, candidate: int | None, current: int | None
) -> int:
    """Like ``_closer_value`` where ``None`` is a forecast, or a report, of no gust."""
    if observed is None or candidate is None or current is None:
        return ((candidate is None) == (observed is None)) - (
            (current is None) == (observed is None)
        )
    return _closer_value(observed, candidate, current)


def _gust_right(observed: int | None, forecast: int | None) -> bool:
    if observed is None or forecast is None:
        return observed is forecast
    return abs(observed - forecast) < GUST_HIT_KT


class _Slot:
    """One slot under one group: what was seen, what counts so far, what is offered."""

    def __init__(
        self,
        slot: int,
        overlay: Overlay,
        current: Conditions,
        seen: Conditions,
        timeline: Timeline,
        tallies: GroupTallies,
    ) -> None:
        self.slot = slot
        self.group = overlay.group
        self.probability = overlay.probability
        self.current = current
        self.seen = seen
        self.timeline = timeline
        self.tallies = tallies
        named = self.group.weather or frozenset()
        self.weather_seen = bool(
            named & scored_weather(seen.weather or frozenset(), seen.visibility)
        )

    def _varied(self, element: Element) -> bool:
        return self.slot in self.timeline.varied[element]

    def _offer(
        self,
        name: TafGroupElement,
        varied: Element,
        *,
        closer: int,
        hit: bool,
        worse: bool,
    ) -> bool:
        if self.probability:
            return self.tallies.prob[name].settle(
                worse=worse, closer=closer, hit=hit, weather_seen=self.weather_seen
            )
        return self.tallies.tempo[name].settle(
            justified=self._varied(varied), closer=closer > 0, hit=hit, worse=worse
        )

    def ceiling(self) -> int | None:
        offered, current, seen = (
            self.group.ceiling,
            self.current.ceiling,
            self.seen.ceiling,
        )
        if offered is None or current is None or seen is None or offered == current:
            return current
        if offered >= VFR_CEILING and current >= VFR_CEILING:
            # Both are VFR: the pilot plans the same way, so the closer one counts.
            return offered if _closer_value(seen, offered, current) > 0 else current
        used = self._offer(
            TafGroupElement.CEILING,
            Element.CEILING,
            closer=closer_category(seen, offered, current, CEILING_TIES),
            hit=offered == seen,
            worse=offered < current,
        )
        return offered if used else current

    def visibility(self) -> int | None:
        offered, current, seen = (
            self.group.visibility,
            self.current.visibility,
            self.seen.visibility,
        )
        if offered is None or current is None or seen is None or offered == current:
            return current
        used = self._offer(
            TafGroupElement.VISIBILITY,
            Element.VISIBILITY,
            closer=closer_category(seen, offered, current, VISIBILITY_TIES),
            hit=offered == seen,
            worse=offered < current,
        )
        return offered if used else current

    def wind(self) -> Wind | None:
        """Direction and speed move together; the gust is an element of its own.

        A TEMPO wind without a gust says the prevailing gusts stop for a time."""
        offered, current, seen = self.group.wind, self.current.wind, self.seen.wind
        if offered is None or current is None or seen is None:
            return current
        chosen = current
        if offered.speed != current.speed:
            if self._offer(
                TafGroupElement.WIND,
                Element.WIND_SPEED,
                closer=_closer_value(seen.speed, offered.speed, current.speed),
                hit=abs(seen.speed - offered.speed) < SPEED_HIT_KT,
                worse=offered.speed > current.speed,
            ):
                chosen = replace(offered, gust=current.gust)
        elif (
            not self.probability
            and offered.direction is not None
            and current.direction is not None
            and seen.direction is not None
            and offered.direction != current.direction
        ):
            gap = direction_gap(seen.direction, offered.direction)
            # No direction is worse than another, so nothing is planned for.
            if self._offer(
                TafGroupElement.WIND,
                Element.WIND_DIRECTION,
                closer=_closer_value(
                    0, gap, direction_gap(seen.direction, current.direction)
                ),
                hit=gap <= DIRECTION_HIT_DEG,
                worse=False,
            ):
                chosen = replace(offered, gust=current.gust)
        if (
            offered.gust != current.gust
            and (offered.gust is not None or not self.probability)
            and self._offer(
                TafGroupElement.GUST,
                Element.GUST,
                closer=_closer_gust(seen.gust, offered.gust, current.gust),
                hit=_gust_right(seen.gust, offered.gust),
                worse=offered.gust is not None
                and (current.gust is None or offered.gust > current.gust),
            )
        ):
            chosen = replace(chosen, gust=offered.gust)
        return chosen

    def weather(self) -> frozenset[TafPhenomenon] | None:
        if self.group.weather_unknown:
            return None
        offered, current, seen_raw = (
            self.group.weather,
            self.current.weather,
            self.seen.weather,
        )
        if offered is None or current is None or seen_raw is None:
            return current
        seen = scored_weather(seen_raw, self.seen.visibility)
        visibility = (
            self.current.visibility
            if self.group.visibility is None
            else self.group.visibility
        )
        chosen = set(current)
        for phenomenon in scored_weather(offered, visibility) - current:
            if self.probability:
                tally = self.tallies.prob_weather[phenomenon]
                tally.slots += 1
                tally.verified += phenomenon in seen
                chosen.add(phenomenon)
            elif self._tempo_weather(phenomenon, right=phenomenon in seen, worse=True):
                chosen.add(phenomenon)
        if not self.probability:
            chosen -= self._paused(current - offered, seen)
        return frozenset(chosen)

    def _paused(
        self, unnamed: frozenset[TafPhenomenon], seen: frozenset[TafPhenomenon]
    ) -> frozenset[TafPhenomenon]:
        """The prevailing weather that stops for a time: what the group does not name,
        all of it for NSW."""
        scored = scored_weather(
            self.current.weather or frozenset(), self.current.visibility
        )
        judged = unnamed & scored
        stopped = frozenset(
            p
            for p in judged
            if self._tempo_weather(p, right=p not in seen, worse=False)
        )
        # Mist that only the rain kept out of the score goes when the rain does.
        return unnamed if stopped and stopped == judged else stopped

    def _tempo_weather(
        self, phenomenon: TafPhenomenon, *, right: bool, worse: bool
    ) -> bool:
        return self.tallies.tempo[TafGroupElement.WEATHER].settle(
            justified=self._varied(WEATHER_ELEMENTS[phenomenon]),
            closer=right,
            hit=right,
            worse=worse,
        )


def apply(
    slot: int,
    overlay: Overlay,
    current: Conditions,
    seen: Conditions,
    timeline: Timeline,
    tallies: GroupTallies,
) -> Conditions:
    """The forecast that counts in ``slot`` once ``overlay`` is taken into account."""
    view = _Slot(slot, overlay, current, seen, timeline, tallies)
    return Conditions(
        wind=view.wind(),
        visibility=view.visibility(),
        ceiling=view.ceiling(),
        weather=view.weather(),
    )


__all__ = [
    "DIRECTION_HIT_DEG",
    "GUST_HIT_KT",
    "SPEED_HIT_KT",
    "GroupTallies",
    "Overlay",
    "ProbTally",
    "ProbWeatherTally",
    "TafGroupElement",
    "TempoTally",
    "apply",
    "closer_category",
]
