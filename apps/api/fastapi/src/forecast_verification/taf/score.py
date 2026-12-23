"""Compare each slot of each TAF with the report in force and count the result."""

import math
from bisect import bisect_left
from collections import Counter, defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from typing import Literal, get_args

from src.iwxxm import taf as taf_reader
from src.verification_sources import IssuedTaf

from . import conditions, groups
from .accuracy import (
    Accuracy,
    AccuracyElement,
    Within,
    comparable,
    measure,
    states,
)
from .conditions import Conditions, TafPhenomenon, scored_weather
from .groups import (
    GroupTallies,
    Overlay,
    ProbTally,
    ProbWeatherTally,
    TempoTally,
)
from .timeline import (
    SLOT_SECONDS,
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
PERSISTENCE_REACH = timedelta(hours=3)

#: What a TAF and the last report are compared on, in the order they are shown.
SkillElement = Literal["ceiling", "visibility", "flight_category", "wind"]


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


#: The measure of a ``Tally`` that each comparison with the last report is a part of.
_COMPARED: dict[SkillElement, str] = {
    "ceiling": "ceiling",
    "visibility": "visibility",
    "flight_category": "flight",
    "wind": "wind",
}

#: What is counted together in a ``Tally``, and so shown or withheld together.
_MEASURES: dict[str, tuple[str, ...]] = {
    "ceiling": ("ceiling",),
    "visibility": ("visibility",),
    "flight": ("flight",),
    "direction": ("direction",),
    "speed": ("speed",),
    "wind": ("wind", "light_wind", "gust"),
    "gust_speed": ("gust_speed",),
    "weather": ("weather", "weather_slots"),
}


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
    #: The gust hits, by whether the forecast gust speed was right too.
    gust_speed: Hits = field(default_factory=Hits)
    weather: dict[TafPhenomenon, Events] = field(
        default_factory=lambda: {p: Events() for p in TafPhenomenon}
    )
    #: Slots in which weather was compared, also when there was none.
    weather_slots: int = 0

    def compared(self) -> dict[str, int]:
        """Slots compared for each measure."""
        return {
            "ceiling": self.ceiling.total(),
            "visibility": self.visibility.total(),
            "flight": self.flight.total(),
            "direction": self.direction.total,
            "speed": self.speed.total,
            "wind": self.wind.total,
            "gust_speed": self.gust_speed.total,
            "weather": self.weather_slots,
        }

    def clear(self, measure: str) -> None:
        empty = Tally()
        for name in _MEASURES[measure]:
            setattr(self, name, getattr(empty, name))

    def add(self, other: Tally) -> None:
        for name in ("ceiling", "visibility", "flight"):
            getattr(self, name).update(getattr(other, name))
        for name in ("direction", "speed", "wind", "gust_speed"):
            mine, theirs = getattr(self, name), getattr(other, name)
            mine.total += theirs.total
            mine.hits += theirs.hits
        pairs = [(self.light_wind, other.light_wind), (self.gust, other.gust)]
        pairs += [(self.weather[p], other.weather[p]) for p in TafPhenomenon]
        for event, more in pairs:
            event.hits += more.hits
            event.misses += more.misses
            event.false_alarms += more.false_alarms
        self.weather_slots += other.weather_slots


@dataclass
class Versus:
    """The TAF beside the report known at its issue, over the slots in which both can
    be verified, so neither is ever counted over more time than the other."""

    slots: int = 0
    #: Slots in the right category.
    taf_right: int = 0
    report_right: int = 0


@dataclass
class Result:
    projections: dict[tuple[int, int], Tally] = field(
        default_factory=lambda: {p: Tally() for p in PROJECTIONS}
    )
    groups: GroupTallies = field(default_factory=GroupTallies)
    accuracy: Accuracy = field(default_factory=Accuracy)
    #: Each TAF against the report known at its issue, kept as the forecast for all
    #: of its period.
    skill: dict[SkillElement, Versus] = field(
        default_factory=lambda: {name: Versus() for name in get_args(SkillElement)}
    )
    #: Rain that is not light, counted by the same rules as all rain.
    moderate_rain: dict[tuple[int, int], Events] = field(default_factory=dict)
    tafs_scored: int = 0
    #: Texts the TAF reader refuses. They are counted, never guessed at.
    tafs_unreadable: int = 0
    #: Reports that say nothing: NIL, slashes only, or no part could be read.
    reports_unreadable: int = 0
    slots: int = 0
    slots_observed: int = 0
    #: UTC hour in which validity began to the TAFs with a report, also of the start
    #: hours that were not asked for.
    tafs_by_start: Counter[int] = field(default_factory=Counter)
    #: For each start hour, the TAFs that added to each count of ``counted``, also of
    #: the start hours that were not asked for.
    contributors: defaultdict[int, Counter[tuple[object, ...]]] = field(
        default_factory=lambda: defaultdict(Counter)
    )
    #: The same for the TAFs with a TEMPO or PROB group that speaks for the count, in a
    #: score without those groups.
    groups_left_out: defaultdict[int, Counter[tuple[object, ...]]] = field(
        default_factory=lambda: defaultdict(Counter)
    )
    #: The TAFs, and those of them with such a group, that are in a result but not in its
    #: comparison with the report known at issue: they had no such report.
    not_compared: defaultdict[int, Counter[tuple[object, ...]]] = field(
        default_factory=lambda: defaultdict(Counter)
    )
    groups_not_compared: defaultdict[int, Counter[tuple[object, ...]]] = field(
        default_factory=lambda: defaultdict(Counter)
    )

    def counted(self) -> dict[tuple[object, ...], int]:
        """Slots behind each result that is shown, and behind each rate that is taken
        over only part of them."""
        found: dict[tuple[object, ...], int] = {
            ("projection", span, name): slots
            for span, tally in self.projections.items()
            for name, slots in tally.compared().items()
        }
        found |= {("accuracy", e): w.slots for e, w in self.accuracy.elements.items()}
        found |= {("skill", e): both.slots for e, both in self.skill.items()}
        found |= {("tempo", e): t.slots for e, t in self.groups.tempo.items()}
        found |= {
            ("tempo_justified", e): t.justified for e, t in self.groups.tempo.items()
        }
        found |= {("prob", e): p.slots for e, p in self.groups.prob.items()}
        found |= {
            ("prob_with_weather", e): p.with_weather
            for e, p in self.groups.prob.items()
        }
        found |= {
            ("prob_weather", p): w.slots for p, w in self.groups.prob_weather.items()
        }
        return found

    def withhold(self, least: int, *, each_start: bool = False) -> None:
        """Empty every result that fewer than ``least`` TAFs stand behind, or with
        ``each_start`` fewer than that of any start hour that was used. The same holds
        for the TAFs by which two results differ, where there are any: those with a
        group that a score leaves out, and those that are not in a comparison. One
        result taken from the other would say how these few did.

        The whole TAF is the sum of its projections, so what is withheld from one is
        not in the sum either."""

        def few(*key: object) -> bool:
            hours = [hour for hour, tafs in self.tafs_by_start.items() if tafs]
            behind = [self.contributors[hour][key] for hour in hours]
            apart = [
                [tafs[hour][key] for hour in hours]
                for tafs in (
                    self.groups_left_out,
                    self.not_compared,
                    self.groups_not_compared,
                )
            ]
            if not each_start:
                behind, apart = [sum(behind)], [[sum(tafs)] for tafs in apart]
            return min(behind, default=0) < least or any(
                0 < number < least for tafs in apart for number in tafs
            )

        for span, tally in self.projections.items():
            for name in _MEASURES:
                if few("projection", span, name):
                    tally.clear(name)
                    if name == "weather":
                        self.moderate_rain[span] = Events()
        for element in self.accuracy.elements:
            if few("accuracy", element):
                self.accuracy.elements[element] = Within()
        for part in self.skill:
            if few("skill", part):
                self.skill[part] = Versus()
        for group, tempo in self.groups.tempo.items():
            tempo.few_justified = few("tempo_justified", group)
            if few("tempo", group):
                self.groups.tempo[group] = TempoTally()
        for group, prob in self.groups.prob.items():
            prob.few_with_weather = few("prob_with_weather", group)
            if few("prob", group):
                self.groups.prob[group] = ProbTally()
        for phenomenon in self.groups.prob_weather:
            if few("prob_weather", phenomenon):
                self.groups.prob_weather[phenomenon] = ProbWeatherTally()

    def overall(self) -> Tally:
        total = Tally()
        for tally in self.projections.values():
            total.add(tally)
        return total


@dataclass(frozen=True)
class SentReport:
    """A report as a forecaster could know it: its own time and when it was sent."""

    observed_at: datetime
    issued_at: datetime
    seen: Conditions


@dataclass(frozen=True)
class _Plan:
    """A TAF as slots: the prevailing forecast and the groups laid over it."""

    start: int
    end: int
    #: ``(first slot, conditions)`` in time order; each holds until the next.
    prevailing: tuple[tuple[int, Conditions], ...]
    #: The TEMPO, PROB and BECMG groups in the order written.
    overlays: tuple[Overlay, ...]

    def at(self, slot: int) -> Conditions:
        """The prevailing forecast of a slot of the TAF."""
        return next(c for first, c in reversed(self.prevailing) if first <= slot)


def _until(slot: int, groups_before: Iterable[Overlay]) -> list[Overlay]:
    """The groups cut off at ``slot``, without those that begin later."""
    return [
        replace(group, end=min(group.end, slot))
        for group in groups_before
        if group.start < slot
    ]


def _plan(taf: taf_reader.Taf, *, light_rain: bool) -> _Plan | None:
    """An FM group replaces all that is written before it (Part-MET, MET.TR.220): a
    change not complete by then never is, and a TEMPO or PROB group ends."""
    if taf.base is None or taf.valid_from is None or taf.valid_to is None:
        return None
    start, end = slot_of(taf.valid_from), slot_of(taf.valid_to)
    steps: list[tuple[int, bool, conditions.Group]] = []
    overlays: list[Overlay] = []
    for change in taf.changes:
        group = conditions.taf_group(
            change,
            temporary=change.indicator not in ("FROM", "BECOMING"),
            light_rain=light_rain,
        )
        if change.indicator == "FROM":
            begin = slot_of(change.start)
            steps = [step for step in steps if step[0] < begin]
            overlays = _until(begin, overlays)
            steps.append((begin, True, group))
        elif change.indicator == "BECOMING":
            # The change is certain only once its period has ended.
            begin, done = slot_of(change.start), slot_of(change.end)
            steps.append((done, False, group))
            overlays.append(
                Overlay(begin, done, probability=False, group=group, becoming=True)
            )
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
    return _Plan(start, end, tuple(prevailing), tuple(overlays))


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
        tally.weather_slots += 1
        for phenomenon, events in tally.weather.items():
            events.count(forecast=phenomenon in called, observed=phenomenon in was)
    if seen.wind is not None and forecast.wind is not None:
        _compare_wind(tally, seen.wind, forecast.wind)


def _direction_right(seen: conditions.Wind, forecast: conditions.Wind) -> bool | None:
    """``None`` when there is no direction to verify."""
    if (
        seen.speed <= DIRECTION_ABOVE_KT
        or seen.direction is None
        or forecast.direction is None
    ):
        return None
    gap = direction_gap(seen.direction, forecast.direction)
    return gap <= groups.DIRECTION_HIT_DEG


def _speed_right(seen: conditions.Wind, forecast: conditions.Wind) -> bool:
    return abs(seen.speed - forecast.speed) < groups.SPEED_HIT_KT


def _wind_right(seen: conditions.Wind, forecast: conditions.Wind) -> bool:
    """Direction and speed together; a light wind only has to be forecast as light."""
    if seen.speed <= LIGHT_OBSERVED_KT:
        return forecast.speed <= LIGHT_FORECAST_KT
    return (
        _speed_right(seen, forecast) and _direction_right(seen, forecast) is not False
    )


def _compare_wind(
    tally: Tally, seen: conditions.Wind, forecast: conditions.Wind
) -> None:
    direction_right = _direction_right(seen, forecast)
    if direction_right is not None:
        tally.direction.count(direction_right)
    light = seen.speed <= LIGHT_OBSERVED_KT
    tally.light_wind.count(forecast=forecast.speed <= LIGHT_FORECAST_KT, observed=light)
    if not light:
        tally.speed.count(_speed_right(seen, forecast))
    tally.wind.count(_wind_right(seen, forecast))
    tally.gust.count(forecast=forecast.gust is not None, observed=seen.gust is not None)
    if seen.gust is not None and forecast.gust is not None:
        tally.gust_speed.count(abs(seen.gust - forecast.gust) < groups.GUST_HIT_KT)


def _categories_right(
    seen: Conditions, forecast: Conditions
) -> tuple[bool | None, ...]:
    """In the right category or not, in the order of ``SkillElement``; ``None`` when
    the report or the forecast does not state it."""
    ceiling = visibility = flight = wind = None
    if seen.ceiling is not None and forecast.ceiling is not None:
        ceiling = seen.ceiling == forecast.ceiling
    if seen.visibility is not None and forecast.visibility is not None:
        visibility = seen.visibility == forecast.visibility
        if seen.ceiling is not None and forecast.ceiling is not None:
            flight = conditions.flight_category(
                seen.ceiling, seen.visibility
            ) == conditions.flight_category(forecast.ceiling, forecast.visibility)
    if seen.wind is not None and forecast.wind is not None:
        wind = _wind_right(seen.wind, forecast.wind)
    return ceiling, visibility, flight, wind


def _against_last_report(
    result: Result, seen: Conditions, forecast: Conditions, known: Conditions
) -> None:
    for versus, taf, report in zip(
        result.skill.values(),
        _categories_right(seen, forecast),
        _categories_right(seen, known),
        strict=True,
    ):
        if taf is not None and report is not None:
            versus.slots += 1
            versus.taf_right += taf
            versus.report_right += report


def _projection(slots_in: int) -> tuple[int, int] | None:
    hour = slots_in // SLOTS_PER_HOUR
    return next((p for p in PROJECTIONS if p[0] <= hour < p[1]), None)


def _known_at(issued_at: datetime, sent: Sequence[SentReport]) -> Conditions | None:
    """The last complete report sent before a TAF was issued, at most three hours old.

    ``sent`` is in the order of the reports' own times, and of one time in the order in
    which they were sent: a correction counts from when it was sent, and from then on
    the report it corrects no longer does."""
    index = bisect_left(sent, issued_at, key=lambda report: report.observed_at)
    settled: datetime | None = None
    while index > 0:
        index -= 1
        report = sent[index]
        if issued_at - report.observed_at > PERSISTENCE_REACH:
            break
        if report.issued_at >= issued_at or report.observed_at == settled:
            continue
        settled = report.observed_at
        seen = report.seen
        if None not in (seen.wind, seen.visibility, seen.ceiling, seen.weather):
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
                if not overlay.becoming and overlay.start <= slot < overlay.end:
                    forecast = groups.apply(
                        slot, overlay, forecast, seen, timeline, result.groups
                    )
        _compare(result.projections[projection], seen, forecast)
        if known is not None:
            _against_last_report(result, seen, forecast, known)


def _spoken_for(
    plan: _Plan,
    timeline: Timeline,
    *,
    first: int,
    last: int,
    skill: bool,
) -> set[tuple[object, ...]]:
    """The counts of ``Result.counted`` in which a TEMPO or PROB group of the TAF has a
    part: it states the element, and a report of its period can be compared with it or
    with the prevailing forecast beside it. A report without the element does not count.
    ``skill``: there was a last report to compare the TAF with."""
    found: set[tuple[object, ...]] = set()
    for overlay in plan.overlays:
        if overlay.becoming:
            continue
        looked_at = None
        for slot in range(
            max(overlay.start, plan.start, first), min(overlay.end, last)
        ):
            seen = timeline.observed.get(slot)
            if seen is None:
                continue
            beside, span = plan.at(slot), _projection(slot - plan.start)
            # A report holds for many slots. Two that are equal in the categories can
            # differ in the exact values.
            if looked_at == (id(seen), id(beside), span):
                continue
            looked_at = (id(seen), id(beside), span)
            for forecast in (beside, conditions.changed_by(beside, overlay.group)):
                found |= _part_in(overlay.group, span, seen, forecast, skill=skill)
    return found


def _part_in(
    group: conditions.Group,
    span: tuple[int, int] | None,
    seen: Conditions,
    forecast: Conditions,
    *,
    skill: bool,
) -> set[tuple[object, ...]]:
    """What is compared in one slot, of all that the group states."""
    measures, tally = _measures_of(group), Tally()
    _compare(tally, seen, forecast)
    compared = {name for name, slots in tally.compared().items() if slots} & measures
    found: set[tuple[object, ...]] = {("projection", span, name) for name in compared}
    if skill:
        # The last report is complete, so it is compared with all that the TAF is.
        found |= {
            ("skill", "flight_category" if name == "flight" else name)
            for name in compared
        }
    return found | {
        ("accuracy", element)
        for element in AccuracyElement
        if states(element, group) and comparable(element, seen, forecast)
    }


def _not_compared(keys: Iterable[tuple[object, ...]]) -> set[tuple[object, ...]]:
    """Of the counts that one TAF has a part in, the comparisons with the last report
    that it is missing from, though it is in the result itself."""
    found = set(keys)
    measured = {key[-1] for key in found if key[0] == "projection"}
    return {
        ("skill", element)
        for element, measure in _COMPARED.items()
        if measure in measured and ("skill", element) not in found
    }


def _measures_of(group: conditions.Group) -> set[str]:
    """What a group can change in a ``Tally``."""
    measures: set[str] = set()
    if group.ceiling is not None:
        measures |= {"ceiling", "flight"}
    if group.visibility is not None:
        # Fog and mist count as weather by the visibility.
        measures |= {"visibility", "flight", "weather"}
    if group.weather is not None or group.weather_unknown:
        measures.add("weather")
    if group.wind is not None:
        measures |= {"direction", "speed", "wind", "gust_speed"}
    return measures


def read_tafs(
    issued: Iterable[IssuedTaf],
) -> tuple[list[tuple[datetime, taf_reader.Taf]], int]:
    """The TAFs to score, with their issue times, and how many could not be read.

    Only original TAFs: an amendment is never scored, and never takes the TAF it
    amends out of the score. Of several for one period (a correction, a repeat) the
    newest issued before the period began counts, or the earliest when all were late."""
    chosen: dict[tuple[str, datetime], tuple[datetime, taf_reader.Taf]] = {}
    unreadable = 0
    for item in sorted(issued, key=lambda i: i.issued_at):
        try:
            taf = taf_reader.parse(item.text, item.issued_at, any_weather=True)
        except taf_reader.TafParseError:
            unreadable += 1
            continue
        if taf.base is None or taf.valid_from is None or taf.status == "AMENDMENT":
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
    sent: Sequence[SentReport] = (),
    start_hour: int | None = None,
    use_groups: bool = True,
    light_rain: bool = True,
) -> Result:
    """Score TAFs of one aerodrome against its reports, up to ``until``.

    A slot before the TAF was issued is not scored: hindsight is not skill. ``sent``
    are the reports to compare each TAF with, in the order ``_known_at`` asks for;
    without them there is no comparison.
    ``use_groups`` off scores the prevailing forecast alone, to show whether the
    TEMPO and PROB groups helped. ``light_rain`` off reads light rain in a TAF as no
    rain, for the rain score alone: give it a timeline of reports read the same way,
    and do not take the accuracy from it."""
    # The other start hours are only counted: how many TAFs stand behind each result.
    result, others = Result(), Result()
    tafs, result.tafs_unreadable = read_tafs(issued)
    counted = {True: result.counted(), False: others.counted()}
    for issued_at, taf in tafs:
        plan = _plan(taf, light_rain=light_rain)
        if plan is None or taf.valid_from is None:
            continue
        # The first whole slot after the issue time.
        first = math.ceil(issued_at.timestamp() / SLOT_SECONDS)
        last = min(plan.end, slot_of(until))
        begins = taf.valid_from.hour
        asked = start_hour in (None, begins)
        into = result if asked else others
        before = into.slots_observed
        known = _known_at(issued_at, sent)
        _score_one(
            into,
            plan,
            timeline,
            first=first,
            last=last,
            use_groups=use_groups,
            known=known,
        )
        if light_rain:
            measure(
                into.accuracy,
                plan.prevailing,
                [o for o in plan.overlays if use_groups or o.becoming],
                timeline.observed,
                first=first,
                last=last,
            )
        scored = into.slots_observed > before
        result.tafs_scored += scored and asked
        result.tafs_by_start[begins] += scored
        now = into.counted()
        grown = {key for key in now if now[key] > counted[asked][key]}
        counted[asked] = now
        result.contributors[begins].update(grown)
        result.not_compared[begins].update(_not_compared(grown))
        spoken: set[tuple[object, ...]] = (
            set()
            if use_groups
            else _spoken_for(
                plan, timeline, first=first, last=last, skill=known is not None
            )
        )
        result.groups_left_out[begins].update(spoken)
        result.groups_not_compared[begins].update(_not_compared(spoken))
    return result


def busts(table: Counter[tuple[int, int]], *, ceiling: bool = False) -> int:
    """Slots two or more categories out. Two VFR ceilings are never a bust."""
    return sum(
        count
        for (seen, forecast), count in table.items()
        if abs(seen - forecast) > 1
        and not (ceiling and min(seen, forecast) >= VFR_CEILING)
    )
