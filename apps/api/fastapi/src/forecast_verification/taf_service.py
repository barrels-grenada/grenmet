"""Read issued TAFs and reports, score them, and shape the answer (#4102).

Computed on request and never stored: both sides are archived where they belong, and
a month takes about two seconds.
"""

import asyncio
import calendar
from collections import Counter
from collections.abc import AsyncGenerator, Coroutine, Generator, Iterable, Sequence
from contextlib import asynccontextmanager, contextmanager, suppress
from datetime import UTC, date, datetime, time, timedelta
from typing import Any

from fastapi.concurrency import run_in_threadpool
from sqlalchemy.ext.asyncio import AsyncSession

from src import verification_sources
from src.db_io import end_transaction
from src.verification_sources import IssuedTaf, PeriodRefused, ReportText

from .exceptions import ScoreUnderWay, ScoringBusy
from .schemas_taf import (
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

#: Fewer TAFs than this are not scored, as a whole or for one element: a score of one or
#: two would be the mark of the forecasters on shift, and it would say little about the
#: forecasts.
MIN_TAFS = 10
#: Validity starts of the routine TAFs, UTC.
START_HOURS = (0, 6, 12, 18)
LONGEST_TAF = timedelta(hours=30)
#: How far outside a TAF a report can still matter, six hours. A TEMPO is justified up to
#: half a window beyond two changes that lie at most a window apart, and either change
#: is seen only with the report on its other side, at most ``REACH`` away.
MARGIN = timedelta(
    seconds=timeline.SLOT_SECONDS
    * (timeline.VARIABILITY_WINDOW * 3 // 2 + timeline.REACH)
)
#: One score at a time per API process: it is pure Python and competes with every
#: other request for the processor. It belongs to the first event loop that waits for
#: it (the API has one), so a test that waits installs its own.
_SCORING = asyncio.Semaphore(1)
#: How long a request waits for its turn before it is told to come back.
SCORING_WAIT_SECONDS = 15
#: Accounts with a score running or waiting. One each, so that nobody can fill the
#: queue for the one place; per process, like the place itself.
_UNDER_WAY: set[str] = set()
BASIS = (
    "Original TAFs as issued, compared every five minutes with the METAR or SPECI in "
    "force (NWS Aviation Verify, as adopted by CIMH in 2007). Amendments are not "
    "scored. While a TEMPO or PROB group is in force, the worse forecast counts unless "
    "conditions varied enough to justify the TEMPO. Hours are forecast hours: each hour "
    "of weather counts once for every TAF that covers it."
)


_Read = tuple[ReportText, conditions.Conditions]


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


def _skill(found: dict[score.SkillElement, score.Versus]) -> list[TafSkill]:
    return [
        TafSkill(
            element=element,
            hours=_hours(both.slots),
            taf_rate=_rate(both.taf_right, both.slots),
            persistence_rate=_rate(both.report_right, both.slots),
            skill=_rate(
                both.taf_right - both.report_right, both.slots - both.report_right
            ),
        )
        for element, both in found.items()
    ]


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
            speed_right_rate=_rate(tally.gust_speed.hits, tally.gust_speed.total),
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
        skill=_skill(result.skill),
        tempo=[
            TafTempoScore(
                element=element,
                hours=_hours(t.slots),
                justified_rate=_rate(t.justified, t.slots),
                hit_rate=None if t.few_justified else _rate(t.hits, t.justified),
                improved_rate=(
                    None if t.few_justified else _rate(t.improved, t.justified)
                ),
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
                verified_with_weather_rate=(
                    None
                    if p.few_with_weather
                    else _rate(p.verified_with_weather, p.with_weather)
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
        # A report that says nothing, NIL too, ends the one before it.
        read = [
            (
                r,
                conditions.read_report(r.text, light_rain=light_rain)
                or conditions.NOTHING,
            )
            for r in reports
        ]
        # Beside a report of the same time that does say something, it is a duplicate.
        told = {r.observed_at for r, seen in read if seen != conditions.NOTHING}
        kept = [
            (r, seen)
            for r, seen in read
            if seen != conditions.NOTHING or r.observed_at not in told
        ]
        sent = [
            score.SentReport(r.observed_at, r.issued_at, seen)
            for r, seen in kept
            if r.issued_at is not None
        ]
        scored = score.score(
            tafs,
            timeline.build((r.observed_at, seen) for r, seen in kept),
            until=until,
            sent=sorted(sent, key=lambda r: (r.observed_at, r.issued_at)),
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
    result.reports_unreadable = sum(seen == conditions.NOTHING for _, seen in read)
    return result


def _month_of(day: date) -> tuple[date, date]:
    days = calendar.monthrange(day.year, day.month)[1]
    return day.replace(day=1), day.replace(day=days)


def period(
    start: date | None, end: date | None, *, now: datetime | None = None
) -> tuple[date, date]:
    """The calendar month asked for, by default the last one that is over (UTC).

    Results are read by the month, so nothing else is given. A month is over once its
    last TAF has ended: until then its scores still move with every report."""
    settled = ((now or datetime.now(UTC)) - LONGEST_TAF).date()
    latest = _month_of(settled.replace(day=1) - timedelta(days=1))
    asked = start or end
    month = latest if asked is None else _month_of(asked)
    if (start or month[0], end or month[1]) != month or month > latest:
        raise PeriodRefused(
            "The period is one whole calendar month (UTC) whose last TAF has ended"
        )
    return month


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


@contextmanager
def _only_one(account: str) -> Generator[None]:
    """Refuse a second score while one of the same account runs or waits."""
    if account in _UNDER_WAY:
        raise ScoreUnderWay(SCORING_WAIT_SECONDS)
    _UNDER_WAY.add(account)
    try:
        yield
    finally:
        _UNDER_WAY.discard(account)


async def _to_the_end[T](work: Coroutine[Any, Any, T]) -> T:
    """Wait for work in a thread, which nobody can stop. A request that is cancelled
    waits as well, however often it is cancelled, so its place stays taken for as long
    as the processor is."""
    task = asyncio.create_task(work)
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        while not task.done():
            with suppress(asyncio.CancelledError):
                await asyncio.wait({task})
        raise


def _reports_from(first: datetime, tafs: Sequence[IssuedTaf]) -> datetime:
    """From when reports matter: for the first TAF too, the last one before its issue
    and the changes that justify a TEMPO."""
    known = min(taf.issued_at for taf in tafs) - score.PERSISTENCE_REACH
    return max(first - LONGEST_TAF, min(first - MARGIN, known))


async def taf_verification(
    session: AsyncSession,
    *,
    account: str,
    organisation_id: str,
    aerodrome: str,
    start: date,
    end: date,
    start_hour: int | None,
    use_groups: bool,
) -> TafVerification:
    """Score the TAFs whose validity began on the days ``start`` to ``end`` (UTC).

    ``account`` is who asks: one score at a time for each. Fewer than ``MIN_TAFS``
    TAFs that a report can be held against are refused, and so is one start hour in a
    month in which another has fewer. The least also holds for each element
    and start hour."""
    first = datetime.combine(start, time(), tzinfo=UTC)
    stop = datetime.combine(end, time(), tzinfo=UTC) + timedelta(days=1)
    with _only_one(account):
        tafs = await verification_sources.issued_tafs(
            session, organisation_id, aerodrome, first, stop
        )
        # The main database has nothing more to give: hold no connection while waiting.
        await end_transaction(session)
        async with _turn():
            reports = (
                await verification_sources.reports(
                    aerodrome,
                    _reports_from(first, tafs),
                    stop + LONGEST_TAF + MARGIN,
                )
                if tafs
                else []
            )
            result = await _to_the_end(
                run_in_threadpool(
                    score_texts,
                    tafs,
                    reports,
                    until=datetime.now(UTC),
                    start_hour=start_hour,
                    use_groups=use_groups,
                )
            )
    if result.tafs_scored < MIN_TAFS:
        raise PeriodRefused(
            f"A score needs at least {MIN_TAFS} TAFs that can be compared with "
            f"reports, and this period has {result.tafs_scored}. It describes a "
            "month of forecasts, not a single TAF."
        )
    if start_hour is not None and any(
        0 < tafs_there < MIN_TAFS for tafs_there in result.tafs_by_start.values()
    ):
        raise PeriodRefused(
            "One start hour is scored only in a month with at least "
            f"{MIN_TAFS} TAFs of every start hour that was used"
        )
    result.withhold(MIN_TAFS, each_start=start_hour is not None)
    return summarise(
        result,
        aerodrome=aerodrome,
        start=start,
        end=end,
        start_hour=start_hour,
        use_groups=use_groups,
    )
