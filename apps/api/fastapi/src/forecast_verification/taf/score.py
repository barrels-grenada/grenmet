"""Compare each slot of each TAF with the report in force and count the result."""

from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from src.iwxxm import taf as taf_reader
from src.verification_sources import IssuedTaf

from . import conditions, groups
from .accuracy import Accuracy, measure
from .conditions import Conditions, TafPhenomenon, scored_weather
from .groups import GroupTallies, Overlay
from .timeline import (
    SLOTS_PER_HOUR,
    VFR_CEILING,
    Timeline,
    direction_gap,
    slot_of,
)

#: Hours after the start of validity, the periods the scores are split into.
PROJECTIONS: tuple[tuple[int, int], ...] = (
    (0, 3),
    (3, 6),
    (6, 12),
    (12, 18),
    (18, 24),
    (24, 30),
)
#: Wind this light, forecast or observed, is "light" and has no direction to verify.
LIGHT_FORECAST_KT = 5
LIGHT_OBSERVED_KT = 6
#: Direction is verified when the observed wind is stronger than this.
DIRECTION_ABOVE_KT = 5
#: How old the report behind the persistence forecast may be when a TAF is issued.
PERSISTENCE_REACH = 3 * SLOTS_PER_HOUR


@dataclass
class Hits:
    total: int = 0
    hits: int = 0

    def count(self, hit: bool) -> None:
        self.total += 1
        self.hits += hit


@dataclass
class Events:
    """A yes or no event: the 2x2 table without its correct negatives."""

    hits: int = 0
    misses: int = 0
    false_alarms: int = 0

    def count(self, *, forecast: bool, observed: bool) -> None:
        self.hits += forecast and observed
        self.misses += observed and not forecast
        self.false_alarms += forecast and not observed


@dataclass
class Tally:
    """Slots counted for one projection."""

    #: ``(observed category, forecast category)`` to slots.
    ceiling: Counter[tuple[int, int]] = field(default_factory=Counter)
    visibility: Counter[tuple[int, int]] = field(default_factory=Counter)
    flight: Counter[tuple[int, int]] = field(default_factory=Counter)
    direction: Hits = field(default_factory=Hits)
    #: Winds observed stronger than light.
    speed: Hits = field(default_factory=Hits)
    #: Direction and speed right together, light winds included.
    wind: Hits = field(default_factory=Hits)
    light_wind: Events = field(default_factory=Events)
    gust: Events = field(default_factory=Events)
    #: Of the gust hits: the forecast gust speed was right too.
    gust_speed_right: int = 0
    weather: dict[TafPhenomenon, Events] = field(
        default_factory=lambda: {p: Events() for p in TafPhenomenon}
    )

    def add(self, other: Tally) -> None:
        for name in ("ceiling", "visibility", "flight"):
            getattr(self, name).update(getattr(other, name))
        for name in ("direction", "speed", "wind"):
            mine, theirs = getattr(self, name), getattr(other, name)
            mine.total += theirs.total
            mine.hits += theirs.hits
        pairs = [(self.light_wind, other.light_wind), (self.gust, other.gust)]
        pairs += [(self.weather[p], other.weather[p]) for p in TafPhenomenon]
        for event, more in pairs:
            event.hits += more.hits
            event.misses += more.misses
            event.false_alarms += more.false_alarms
        self.gust_speed_right += other.gust_speed_right


@dataclass
class Result:
    projections: dict[tuple[int, int], Tally] = field(
        default_factory=lambda: {p: Tally() for p in PROJECTIONS}
    )
    groups: GroupTallies = field(default_factory=GroupTallies)
    accuracy: Accuracy = field(default_factory=Accuracy)
    #: The report known when each TAF was issued, kept as the forecast for all of it,
    #: and the TAFs over the same slots.
    persistence: Tally = field(default_factory=Tally)
    against_persistence: Tally = field(default_factory=Tally)
    #: Rain that is not light, counted by the same rules as all rain.
    moderate_rain: dict[tuple[int, int], Events] = field(default_factory=dict)
    tafs_scored: int = 0
    #: Texts the TAF reader refuses. They are counted, never guessed at.
    tafs_unreadable: int = 0
    #: Reports that say nothing: NIL, slashes only, or no part could be read.
    reports_unreadable: int = 0
    slots: int = 0
    slots_observed: int = 0

    def overall(self) -> Tally:
        total = Tally()
        for tally in self.projections.values():
            total.add(tally)
        return total


@dataclass(frozen=True)
class _Plan:
    """A TAF as slots: the prevailing forecast and the groups laid over it."""

    start: int
    end: int
    #: ``(first slot, conditions)`` in time order; each holds until the next.
    prevailing: tuple[tuple[int, Conditions], ...]
    overlays: tuple[Overlay, ...]
    #: The BECMG groups while their change is under way.
    transitions: tuple[Overlay, ...]


def _plan(taf: taf_reader.Taf, *, light_rain: bool) -> _Plan | None:
    if taf.base is None or taf.valid_from is None or taf.valid_to is None:
        return None
    start, end = slot_of(taf.valid_from), slot_of(taf.valid_to)
    steps: list[tuple[int, bool, conditions.Group]] = []
    overlays: list[Overlay] = []
    transitions: list[Overlay] = []
    for change in taf.changes:
        group = conditions.taf_group(
            change,
            temporary=change.indicator not in ("FROM", "BECOMING"),
            light_rain=light_rain,
        )
        if change.indicator == "FROM":
            steps.append((slot_of(change.start), True, group))
        elif change.indicator == "BECOMING":
            # The change is certain only once its period has ended.
            begin, done = slot_of(change.start), slot_of(change.end)
            steps.append((done, False, group))
            transitions.append(Overlay(begin, done, probability=False, group=group))
        else:
            overlays.append(
                Overlay(
                    slot_of(change.start),
                    slot_of(change.end),
                    probability=str(change.indicator).startswith("PROBABILITY"),
                    group=group,
                )
            )
    current = conditions.stated_in_full(
        conditions.taf_group(taf.base, light_rain=light_rain)
    )
    prevailing = [(start, current)]
    for slot, complete, group in sorted(steps, key=lambda step: step[0]):
        current = (
            conditions.stated_in_full(group)
            if complete
            else conditions.changed_by(current, group)
        )
        prevailing.append((slot, current))
    return _Plan(start, end, tuple(prevailing), tuple(overlays), tuple(transitions))


def _compare(tally: Tally, seen: Conditions, forecast: Conditions) -> None:
    if seen.ceiling is not None and forecast.ceiling is not None:
        tally.ceiling[seen.ceiling, forecast.ceiling] += 1
    if seen.visibility is not None and forecast.visibility is not None:
        tally.visibility[seen.visibility, forecast.visibility] += 1
        if seen.ceiling is not None and forecast.ceiling is not None:
            tally.flight[
                conditions.flight_category(seen.ceiling, seen.visibility),
                conditions.flight_category(forecast.ceiling, forecast.visibility),
            ] += 1
    if seen.weather is not None and forecast.weather is not None:
        was = scored_weather(seen.weather, seen.visibility)
        called = scored_weather(forecast.weather, forecast.visibility)
        for phenomenon, events in tally.weather.items():
            events.count(forecast=phenomenon in called, observed=phenomenon in was)
    if seen.wind is not None and forecast.wind is not None:
        _compare_wind(tally, seen.wind, forecast.wind)


def _compare_wind(
    tally: Tally, seen: conditions.Wind, forecast: conditions.Wind
) -> None:
    direction_right = True
    if (
        seen.speed > DIRECTION_ABOVE_KT
        and seen.direction is not None
        and forecast.direction is not None
    ):
        gap = direction_gap(seen.direction, forecast.direction)
        direction_right = gap <= groups.DIRECTION_HIT_DEG
        tally.direction.count(direction_right)
    light = seen.speed <= LIGHT_OBSERVED_KT
    called_light = forecast.speed <= LIGHT_FORECAST_KT
    tally.light_wind.count(forecast=called_light, observed=light)
    if light:
        tally.wind.count(called_light)
    else:
        right = abs(seen.speed - forecast.speed) < groups.SPEED_HIT_KT
        tally.speed.count(right)
        tally.wind.count(right and direction_right)
    tally.gust.count(forecast=forecast.gust is not None, observed=seen.gust is not None)
    if seen.gust is not None and forecast.gust is not None:
        tally.gust_speed_right += abs(seen.gust - forecast.gust) < groups.GUST_HIT_KT


def _projection(slots_in: int) -> tuple[int, int] | None:
    hour = slots_in // SLOTS_PER_HOUR
    return next((p for p in PROJECTIONS if p[0] <= hour < p[1]), None)


def _known_at(issue: int, timeline: Timeline) -> Conditions | None:
    """The last complete report before a TAF was issued."""
    for slot in range(issue - 1, issue - 1 - PERSISTENCE_REACH, -1):
        seen = timeline.observed.get(slot)
        if seen is not None and None not in (
            seen.wind,
            seen.visibility,
            seen.ceiling,
            seen.weather,
        ):
            return seen
    return None


def _score_one(
    result: Result,
    plan: _Plan,
    timeline: Timeline,
    *,
    first: int,
    last: int,
    use_groups: bool,
    known: Conditions | None,
) -> None:
    step = 0
    for slot in range(plan.start, min(plan.end, last)):
        while step + 1 < len(plan.prevailing) and plan.prevailing[step + 1][0] <= slot:
            step += 1
        projection = _projection(slot - plan.start)
        if slot < first or projection is None:
            continue
        result.slots += 1
        seen = timeline.observed.get(slot)
        if seen is None:
            continue
        result.slots_observed += 1
        forecast = plan.prevailing[step][1]
        if use_groups:
            for overlay in plan.overlays:
                if overlay.start <= slot < overlay.end:
                    forecast = groups.apply(
                        slot, overlay, forecast, seen, timeline, result.groups
                    )
        _compare(result.projections[projection], seen, forecast)
        if known is not None:
            _compare(result.against_persistence, seen, forecast)
            _compare(result.persistence, seen, known)


def read_tafs(
    issued: Iterable[IssuedTaf], *, start_hour: int | None = None
) -> tuple[list[tuple[datetime, taf_reader.Taf]], int]:
    """The TAFs to score, with their issue times, and how many could not be read.

    Only original TAFs: an amendment is never scored, and never takes the TAF it
    amends out of the score. Of several for one period (a correction, a repeat) the
    newest issued before the period began counts, or the earliest when all were late."""
    chosen: dict[tuple[str, datetime], tuple[datetime, taf_reader.Taf]] = {}
    unreadable = 0
    for item in sorted(issued, key=lambda i: i.issued_at):
        try:
            taf = taf_reader.parse(item.text, item.issued_at)
        except taf_reader.TafParseError:
            unreadable += 1
            continue
        if taf.base is None or taf.valid_from is None or taf.status == "AMENDMENT":
            continue
        if start_hour is not None and taf.valid_from.hour != start_hour:
            continue
        key = (taf.icao, taf.valid_from)
        if key not in chosen or item.issued_at <= taf.valid_from:
            chosen[key] = (item.issued_at, taf)
    return sorted(chosen.values(), key=lambda c: c[0]), unreadable


def score(
    issued: Sequence[IssuedTaf],
    timeline: Timeline,
    *,
    until: datetime,
    start_hour: int | None = None,
    use_groups: bool = True,
    light_rain: bool = True,
) -> Result:
    """Score TAFs of one aerodrome against its reports, up to ``until``.

    A slot before the TAF was issued is not scored: hindsight is not skill.
    ``use_groups`` off scores the prevailing forecast alone, to show whether the
    TEMPO and PROB groups helped. ``light_rain`` off reads light rain in a TAF as no
    rain, for the rain score alone: give it a timeline of reports read the same way,
    and take neither the accuracy nor the comparison with persistence from it."""
    result = Result()
    tafs, result.tafs_unreadable = read_tafs(issued, start_hour=start_hour)
    for issued_at, taf in tafs:
        plan = _plan(taf, light_rain=light_rain)
        if plan is None:
            continue
        # The first whole slot after the issue time.
        first = slot_of(issued_at + timedelta(seconds=149))
        before = result.slots_observed
        _score_one(
            result,
            plan,
            timeline,
            first=first,
            last=slot_of(until),
            use_groups=use_groups,
            known=_known_at(slot_of(issued_at), timeline) if light_rain else None,
        )
        if light_rain:
            measure(
                result.accuracy,
                plan.prevailing,
                (*plan.transitions, *(plan.overlays if use_groups else ())),
                timeline.observed,
                first=first,
                last=min(plan.end, slot_of(until)),
            )
        result.tafs_scored += result.slots_observed > before
    return result


def busts(table: Counter[tuple[int, int]], *, ceiling: bool = False) -> int:
    """Slots two or more categories out. Two VFR ceilings are never a bust."""
    return sum(
        count
        for (seen, forecast), count in table.items()
        if abs(seen - forecast) > 1
        and not (ceiling and min(seen, forecast) >= VFR_CEILING)
    )
