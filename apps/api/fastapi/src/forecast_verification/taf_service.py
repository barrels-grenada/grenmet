"""Read issued TAFs and reports, score them, and shape the answer (#4102).

Computed on request and never stored: both sides are archived where they belong, and
a month takes well under a second.
"""

import asyncio
from collections import Counter
from collections.abc import AsyncGenerator, Iterable, Sequence
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, time, timedelta

from fastapi.concurrency import run_in_threadpool
from sqlalchemy.ext.asyncio import AsyncSession

from src import verification_sources
from src.db_io import end_transaction
from src.exceptions import AppValidationError
from src.utils.datetime import utc_now
from src.verification_sources import IssuedTaf, ReportText

from .exceptions import ScoringBusy
from .schemas_taf import (
    SkillElement,
    TafAccuracy,
    TafCategoryScore,
    TafCategoryScores,
    TafCoverage,
    TafEventScore,
    TafGustScore,
    TafHitScore,
    TafProbScore,
    TafProbWeatherScore,
    TafProjectionScore,
    TafScore,
    TafSkill,
    TafTempoScore,
    TafVerification,
    TafWeatherScore,
)
from .taf import accuracy, conditions, score, timeline

DEFAULT_DAYS = 30
MAX_DAYS = 92
#: Validity starts of the routine TAFs, UTC.
START_HOURS = (0, 6, 12, 18)
#: The longest TAF, and how far outside the period a report can still matter.
LONGEST_TAF = timedelta(hours=30)
MARGIN = timedelta(hours=3)
#: One score at a time per API process: it is pure Python and competes with every
#: other request for the processor. It belongs to the first event loop that waits for
#: it (the API has one), so a test that waits installs its own.
_SCORING = asyncio.Semaphore(1)
#: How long a request waits for its turn before it is told to come back.
SCORING_WAIT_SECONDS = 15
BASIS = (
    "Original TAFs as issued, compared every five minutes with the METAR or SPECI in "
    "force (NWS Aviation Verify, as adopted by CIMH in 2007). Amendments are not "
    "scored. While a TEMPO or PROB group is in force, the worse forecast counts unless "
    "conditions varied enough to justify the TEMPO. Hours are forecast hours: each hour "
    "of weather counts once for every TAF that covers it."
)


_Read = tuple[datetime, conditions.Conditions | None]


def _hours(slots: int) -> float:
    return round(slots / timeline.SLOTS_PER_HOUR, 2)


def _rate(part: int, whole: int) -> float | None:
    return None if whole == 0 else round(part / whole, 3)


def _categories(
    table: Counter[tuple[int, int]], labels: Sequence[str], *, ceiling: bool = False
) -> TafCategoryScores:
    total = table.total()
    rows = []
    for category, label in enumerate(labels, start=1):
        observed = sum(n for (seen, _), n in table.items() if seen == category)
        forecast = sum(n for (_, called), n in table.items() if called == category)
        hit = table[category, category]
        rows.append(
            TafCategoryScore(
                category=category,
                label=label,
                hours_observed=_hours(observed),
                hours_forecast=_hours(forecast),
                hours_hit=_hours(hit),
                pod=_rate(hit, observed),
                far=_rate(forecast - hit, forecast),
                csi=_rate(hit, observed + forecast - hit),
            )
        )
    correct = sum(n for (seen, called), n in table.items() if seen == called)
    return TafCategoryScores(
        hours=_hours(total),
        correct_rate=_rate(correct, total),
        bust_rate=_rate(score.busts(table, ceiling=ceiling), total),
        categories=rows,
    )


def _hits(hits: score.Hits) -> TafHitScore:
    return TafHitScore(hours=_hours(hits.total), hit_rate=_rate(hits.hits, hits.total))


def _event(events: score.Events) -> TafEventScore:
    observed = events.hits + events.misses
    return TafEventScore(
        hours_observed=_hours(observed),
        hours_hit=_hours(events.hits),
        false_alarm_hours=_hours(events.false_alarms),
        pod=_rate(events.hits, observed),
        far=_rate(events.false_alarms, events.hits + events.false_alarms),
        csi=_rate(events.hits, observed + events.false_alarms),
    )


def _accuracy(found: accuracy.Accuracy) -> list[TafAccuracy]:
    return [
        TafAccuracy(
            element=element,
            hours=_hours(within.slots),
            within_rate=(
                None if within.slots == 0 else round(within.right / within.slots, 3)
            ),
            minimum_rate=accuracy.MINIMUM[element],
        )
        for element, within in found.elements.items()
    ]


def _right(tally: score.Tally) -> dict[SkillElement, tuple[int, int]]:
    """Slots in the right category, and all slots, of what the skill compares."""
    tables: dict[SkillElement, Counter[tuple[int, int]]] = {
        "ceiling": tally.ceiling,
        "visibility": tally.visibility,
        "flight_category": tally.flight,
    }
    found = {
        name: (sum(n for (a, b), n in table.items() if a == b), table.total())
        for name, table in tables.items()
    }
    return {**found, "wind": (tally.wind.hits, tally.wind.total)}


def _skill(result: score.Result) -> list[TafSkill]:
    ours, theirs = _right(result.against_persistence), _right(result.persistence)
    rows = []
    for element, (right, total) in ours.items():
        kept, _ = theirs[element]
        rows.append(
            TafSkill(
                element=element,
                hours=_hours(total),
                taf_rate=_rate(right, total),
                persistence_rate=_rate(kept, total),
                skill=_rate(right - kept, total - kept),
            )
        )
    return rows


def _score(tally: score.Tally, moderate_rain: score.Events) -> TafScore:
    return TafScore(
        ceiling=_categories(tally.ceiling, conditions.CEILING_LABELS, ceiling=True),
        visibility=_categories(tally.visibility, conditions.VISIBILITY_LABELS),
        flight_category=_categories(tally.flight, conditions.FLIGHT_LABELS),
        wind_direction=_hits(tally.direction),
        wind_speed=_hits(tally.speed),
        wind=_hits(tally.wind),
        light_wind=_event(tally.light_wind),
        gusts=TafGustScore(
            **_event(tally.gust).model_dump(),
            speed_right_rate=_rate(tally.gust_speed_right, tally.gust.hits),
        ),
        weather=[
            TafWeatherScore(phenomenon=phenomenon, **_event(events).model_dump())
            for phenomenon, events in tally.weather.items()
        ],
        moderate_rain=_event(moderate_rain),
    )


def _total(events: Iterable[score.Events]) -> score.Events:
    total = score.Events()
    for more in events:
        total.hits += more.hits
        total.misses += more.misses
        total.false_alarms += more.false_alarms
    return total


def summarise(
    result: score.Result,
    *,
    aerodrome: str,
    start: date,
    end: date,
    start_hour: int | None,
    use_groups: bool,
) -> TafVerification:
    """The counts of a result as hours and rates."""
    days = (end - start).days + 1
    return TafVerification(
        aerodrome=aerodrome,
        start=start,
        end=end,
        start_hour=start_hour,
        tempo_prob_included=use_groups,
        basis=BASIS,
        coverage=TafCoverage(
            tafs_expected=days * (len(START_HOURS) if start_hour is None else 1),
            tafs_scored=result.tafs_scored,
            tafs_unreadable=result.tafs_unreadable,
            reports_unreadable=result.reports_unreadable,
            observed_rate=_rate(result.slots_observed, result.slots),
        ),
        overall=_score(result.overall(), _total(result.moderate_rain.values())),
        projections=[
            TafProjectionScore(
                from_hour=span[0],
                to_hour=span[1],
                score=_score(tally, result.moderate_rain.get(span, score.Events())),
            )
            for span, tally in result.projections.items()
        ],
        icao_accuracy=_accuracy(result.accuracy),
        skill=_skill(result),
        tempo=[
            TafTempoScore(
                element=element,
                hours=_hours(t.slots),
                justified_rate=_rate(t.justified, t.slots),
                hit_rate=_rate(t.hits, t.justified),
                improved_rate=_rate(t.improved, t.justified),
                should_be_prevailing_rate=_rate(t.should_be_prevailing, t.slots),
                benign_rate=_rate(t.benign, t.slots),
                hurt_rate=_rate(t.hurt, t.slots),
            )
            for element, t in result.groups.tempo.items()
        ],
        prob=[
            TafProbScore(
                element=element,
                hours=_hours(p.slots),
                verified_rate=_rate(p.verified, p.slots),
                verified_with_weather_rate=_rate(
                    p.verified_with_weather, p.with_weather
                ),
                improved_rate=_rate(p.improved, p.slots),
                hurt_rate=_rate(p.hurt, p.slots),
            )
            for element, p in result.groups.prob.items()
        ],
        prob_weather=[
            TafProbWeatherScore(
                phenomenon=phenomenon,
                hours=_hours(w.slots),
                verified_rate=_rate(w.verified, w.slots),
            )
            for phenomenon, w in result.groups.prob_weather.items()
        ],
    )


def score_texts(
    tafs: Sequence[IssuedTaf],
    reports: Sequence[ReportText],
    *,
    until: datetime,
    start_hour: int | None = None,
    use_groups: bool = True,
) -> score.Result:
    """Score TAF texts against report texts. Pure; the script uses it on files.

    Twice: the second time light rain counts as no rain, on both sides, which leaves
    the first score, and its TEMPO and PROB results, as they are."""

    def run(*, light_rain: bool) -> tuple[score.Result, list[_Read]]:
        read = [
            (r.observed_at, conditions.read_report(r.text, light_rain=light_rain))
            for r in reports
        ]
        usable = [(at, seen) for at, seen in read if seen is not None]
        scored = score.score(
            tafs,
            timeline.build(usable),
            until=until,
            start_hour=start_hour,
            use_groups=use_groups,
            light_rain=light_rain,
        )
        return scored, read

    result, read = run(light_rain=True)
    heavier, _ = run(light_rain=False)
    result.moderate_rain = {
        span: tally.weather[conditions.TafPhenomenon.RAIN]
        for span, tally in heavier.projections.items()
    }
    result.reports_unreadable = sum(
        seen is None or seen == conditions.NOTHING for _, seen in read
    )
    return result


def period(
    start: date | None, end: date | None, *, today: date | None = None
) -> tuple[date, date]:
    """The days asked for, by default the last thirty that are over (UTC)."""
    last = end or (today or utc_now().date()) - timedelta(days=1)
    first = start or last - timedelta(days=DEFAULT_DAYS - 1)
    if first > last:
        raise AppValidationError("The period must end on or after the day it starts")
    if (last - first).days >= MAX_DAYS:
        raise AppValidationError(f"The period may cover at most {MAX_DAYS} days")
    return first, last


@asynccontextmanager
async def _turn() -> AsyncGenerator[None]:
    """Wait for the one place to score; ``ScoringBusy`` when it takes too long."""
    try:
        async with asyncio.timeout(SCORING_WAIT_SECONDS):
            await _SCORING.acquire()
    except TimeoutError as exc:
        raise ScoringBusy(SCORING_WAIT_SECONDS) from exc
    try:
        yield
    finally:
        _SCORING.release()


async def taf_verification(
    session: AsyncSession,
    *,
    organisation_id: str,
    aerodrome: str,
    start: date,
    end: date,
    start_hour: int | None,
    use_groups: bool,
) -> TafVerification:
    """Score the TAFs whose validity began on the days ``start`` to ``end`` (UTC)."""
    first = datetime.combine(start, time(), tzinfo=UTC)
    stop = datetime.combine(end, time(), tzinfo=UTC) + timedelta(days=1)
    tafs = await verification_sources.issued_tafs(
        session, organisation_id, aerodrome, first, stop
    )
    # The main database has nothing more to give: hold no connection while waiting.
    await end_transaction(session)
    async with _turn():
        reports = (
            await verification_sources.reports(
                aerodrome, first - MARGIN, stop + LONGEST_TAF + MARGIN
            )
            if tafs
            else []
        )
        result = await run_in_threadpool(
            score_texts,
            tafs,
            reports,
            until=datetime.now(UTC),
            start_hour=start_hour,
            use_groups=use_groups,
        )
    return summarise(
        result,
        aerodrome=aerodrome,
        start=start,
        end=end,
        start_hour=start_hour,
        use_groups=use_groups,
    )
