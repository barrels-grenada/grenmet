"""Score published forecasts against approved observations, and read the scores.

Service functions flush and never commit; the caller owns the transaction.
"""

import logging
from collections.abc import Iterable
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import httpx
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from src import provider_health, verification_sources
from src.db_io import end_transaction
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA
from src.verification_sources import ForecastDay, ObservedDay

from . import open_meteo, scoring
from .config import ReferenceConfig, reference_settings
from .models import (
    DailyScore,
    LegacyDailyScore,
    RainOutcome,
    ReferenceFetch,
    ReferenceForecast,
)
from .schemas import (
    DayWind,
    DirectionScores,
    ForecastVerification,
    RainComparison,
    RainScores,
    ReferenceDay,
    ReferenceSummary,
    ValueScores,
    VerificationDay,
    VerificationMeasures,
    VerificationSummary,
)

logger = logging.getLogger(__name__)

#: The one station of the first slice: Maurice Bishop International Airport.
MBIA_STATION = "78958"
#: Days back the nightly job rescores, so a late approval fills in its day.
RESCORE_DAYS = 100
FIRST_SCORE_DAY = date(2027, 1, 1)
#: Rows of one write.
WRITE_ROWS = 500
#: The longest range one read may ask for.
MAX_DAYS = 90
DEFAULT_DAYS = 30
BASIS = (
    "The published forecast is national; the observation is the approved wxRegister "
    "record at MBIA (78958). Scores show how the national forecast fared at the "
    "airport, not how accurate it is across Grenada. The forecast matched is the "
    "evening outlook of the day before, as last published before midnight in Grenada. "
    "Tonight uses the outlook in force at 6 PM. "
    "A forecast day runs from 7 AM to 7 AM: its minimum is the lowest in those 24 "
    "hours, and the minimum of Tonight the lowest from 6 PM to 7 AM before it. "
    "Rain is a 24 hour total of 0.2 mm or more, read at 8 AM the next day, so it "
    "covers 8 AM to 8 AM and shares 23 of its 24 hours with the forecast; the "
    "forecast calls for rain on Medium or High, or 50 % and over (provisional until "
    "GMS defines the event). Wind is the highest hourly wind of the forecast day "
    "against the upper end of the forecast range. "
    "A day without enough approved readings has no score for that value."
)


def grenada_today() -> date:
    return datetime.now(UTC).astimezone(GRENADA).date()


def _naive_utc(moment: datetime) -> datetime:
    return moment.astimezone(UTC).replace(tzinfo=None)


def _row(
    day: ForecastDay, observed: dict[date, ObservedDay], *, today: date
) -> dict[str, object]:
    """The forecast, observations, scores and values for persistence."""
    none = ObservedDay(day=day.day, max_c=None, min_c=None, rain_mm=None)
    one = timedelta(days=1)
    seen = observed.get(day.day, none)
    before = observed.get(day.day - one, none)
    last_whole = observed.get(day.day - 2 * one, none)
    scored = scoring.score_day(day, seen)
    # The night after yesterday is not over: its winds would be those of a part.
    wind_window_complete = day.day + one < today
    maximum_report = max(
        (reading for reading in before.max_readings if reading[0] <= day.published_at),
        key=lambda reading: reading[0],
        default=None,
    )
    return {
        "station_id": MBIA_STATION,
        "day": day.day,
        "forecast_product_id": day.product_id,
        "forecast_revision": day.revision,
        "forecast_published_at": _naive_utc(day.published_at),
        "forecast_max_c": day.max_c,
        "forecast_min_c": day.min_c,
        "forecast_rain": day.rain_expected,
        "forecast_wind_from_deg": day.wind_from_deg,
        "forecast_wind_to_deg": day.wind_to_deg,
        "forecast_wind_min_kt": day.wind_min_kt,
        "forecast_wind_max_kt": day.wind_max_kt,
        "forecast_gust_kt": day.gust_kt,
        "observed_max_c": seen.max_c,
        "observed_min_c": seen.day_min_c,
        "forecast_tonight_min_c": day.tonight_min_c,
        "observed_tonight_min_c": seen.min_c,
        "observed_rain_mm": seen.rain_mm,
        "observed_wind_max_kt": seen.wind_max_kt,
        "observed_wind_mean_kt": seen.wind_mean_kt,
        "observed_wind_dir_deg": seen.wind_dir_deg,
        "observed_wind_hours": seen.wind_hours,
        "observed_gust_kt": seen.gust_kt,
        "wind_window_complete": wind_window_complete,
        "persistence_max_c": maximum_report[1] if maximum_report else None,
        "persistence_min_c": last_whole.day_min_c,
        "persistence_tonight_min_c": before.min_c,
        "persistence_rain": None
        if last_whole.rain_mm is None
        else last_whole.rain_mm >= scoring.RAIN_DAY_MM,
        "persistence_wind_max_kt": last_whole.wind_max_kt
        if scoring.whole_wind(last_whole.wind_hours)
        else None,
        "max_abs_error_c": scored.max_abs_error_c,
        "min_abs_error_c": scored.min_abs_error_c,
        "rain_outcome": scored.rain_outcome.value if scored.rain_outcome else None,
        "method": scoring.METHOD,
        "scored_at": utc_now(),
    }


async def score_recent(session: AsyncSession, *, today: date) -> int:
    """Score the ``RESCORE_DAYS`` days before ``today`` (Grenada), and from the oldest
    day that older rules scored; safe to rerun.

    Today is left out: its observations are not all in. Returns the days written."""
    last = today - timedelta(days=1)
    first = max(FIRST_SCORE_DAY, today - timedelta(days=RESCORE_DAYS))
    if last < first:
        return 0
    if not verification_sources.sources_ready():
        logger.warning(
            "Forecast verification has no source registered",
            extra={"area": "forecast_verification"},
        )
        return 0
    oldest = await session.scalar(
        select(func.min(DailyScore.day)).where(
            DailyScore.station_id == MBIA_STATION, DailyScore.method < scoring.METHOD
        )
    )
    unscored_legacy = await session.scalar(
        select(func.min(LegacyDailyScore.day)).where(
            LegacyDailyScore.station_id == MBIA_STATION,
            LegacyDailyScore.day >= FIRST_SCORE_DAY,
            ~select(DailyScore.day)
            .where(
                DailyScore.station_id == LegacyDailyScore.station_id,
                DailyScore.day == LegacyDailyScore.day,
            )
            .exists(),
        )
    )
    first = max(FIRST_SCORE_DAY, min(first, oldest or first, unscored_legacy or first))
    # Both sources read other databases: no transaction stays open for them.
    await end_transaction(session)
    forecasts = await verification_sources.forecast_days(first, last)
    # Two days more before, for persistence.
    observed = {
        row.day: row
        for row in await verification_sources.observed_days(
            MBIA_STATION, first - timedelta(days=2), last
        )
    }
    values = [_row(forecast, observed, today=today) for forecast in forecasts]
    # A statement holds at most 32,767 values: a long range goes in parts.
    for start in range(0, len(values), WRITE_ROWS):
        statement = insert(DailyScore).values(values[start : start + WRITE_ROWS])
        await session.execute(
            statement.on_conflict_do_update(
                index_elements=[DailyScore.station_id, DailyScore.day],
                set_={
                    column.name: statement.excluded[column.name]
                    for column in DailyScore.__table__.columns
                    if column.name not in {"station_id", "day"}
                },
            )
        )
    await session.flush()
    return len(values)


async def refresh_reference(
    session: AsyncSession,
    *,
    today: date,
    config: ReferenceConfig = reference_settings,
    client: httpx.AsyncClient | None = None,
) -> int:
    """Store Open-Meteo's forecast for the days after ``today`` (Grenada).

    Returns rows stored; 0 when disabled. A failed request raises ``ProviderError``
    before anything is written, so the stored rows stay as they were. Rows are
    keyed by the day issued, so a rerun on the same day overwrites only that day's
    issue and an earlier issue is never rewritten. Commits."""
    if not config.OPEN_METEO_ENABLED:
        return 0
    return await _refresh(
        session,
        today=today,
        config=config,
        client=client,
        source=open_meteo.SOURCE,
        provider="open_meteo",
        model=None,
    )


async def refresh_ecmwf(
    session: AsyncSession,
    *,
    today: date,
    config: ReferenceConfig = reference_settings,
    client: httpx.AsyncClient | None = None,
) -> int:
    """Store ECMWF IFS's forecast (as served by Open-Meteo) the same way.

    0 unless both ``ECMWF_ENABLED`` and ``OPEN_METEO_ENABLED`` are set. Commits."""
    if not (config.ECMWF_ENABLED and config.OPEN_METEO_ENABLED):
        return 0
    return await _refresh(
        session,
        today=today,
        config=config,
        client=client,
        source=open_meteo.ECMWF_SOURCE,
        provider="ecmwf_ifs",
        model=open_meteo.ECMWF_MODEL,
    )


async def _refresh(
    session: AsyncSession,
    *,
    today: date,
    config: ReferenceConfig,
    client: httpx.AsyncClient | None,
    source: str,
    provider: str,
    model: str | None,
) -> int:
    # No external call inside an open transaction (#2596).
    await end_transaction(session)
    owned = client is None
    http = client or open_meteo.make_client(config)
    try:
        with provider_health.watch(
            provider, "daily", errors=(open_meteo.ProviderError,)
        ):
            rows = await open_meteo.fetch_daily(http, config, model=model)
    finally:
        if owned:
            await http.aclose()
    fetched_at = utc_now()
    # Record the success first so a quiet window still reads as fresh.
    marker = insert(ReferenceFetch).values(feed=source, fetched_at=fetched_at)
    await session.execute(
        marker.on_conflict_do_update(
            index_elements=["feed"], set_={"fetched_at": marker.excluded.fetched_at}
        )
    )
    # Only days still ahead: today's own value is not a forecast made the day before.
    values = [
        {
            "source": source,
            "station_id": MBIA_STATION,
            "issued_on": today,
            "fetched_at": fetched_at,
            "day": row["day"],
            "max_c": row["max_c"],
            "min_c": row["min_c"],
            "precipitation_mm": row["precipitation_mm"],
        }
        for row in rows
        if row["day"] > today
    ]
    if values:
        statement = insert(ReferenceForecast).values(values)
        await session.execute(
            statement.on_conflict_do_update(
                index_elements=["source", "station_id", "day", "issued_on"],
                set_={
                    name: statement.excluded[name]
                    for name in ("max_c", "min_c", "precipitation_mm", "fetched_at")
                },
            )
        )
    await session.commit()
    return len(values)


def _error(forecast: Decimal | None, observed: Decimal | None) -> float | None:
    if forecast is None or observed is None:
        return None
    return float(abs(forecast - observed))


def _reference_summary(
    rows: list[DailyScore], reference: dict[date, ReferenceForecast], source: str
) -> ReferenceSummary | None:
    """Bias, MAE and RMSE of both forecasts over the days where both have one.

    The model's day is a calendar day, so its minimum is that of the night before the
    forecast day: it is compared with the minimum of Tonight."""
    if not reference:
        return None
    # Signed errors (forecast minus observed) per element: ours, then the reference.
    errors: dict[str, tuple[list[float], list[float]]] = {
        "max": ([], []),
        "min": ([], []),
    }
    for row in rows:
        ref = reference.get(row.day)
        if ref is None:
            continue
        for name, ours, theirs, seen in (
            ("max", row.forecast_max_c, ref.max_c, row.observed_max_c),
            (
                "min",
                row.forecast_tonight_min_c,
                ref.min_c,
                row.observed_tonight_min_c,
            ),
        ):
            ours_error = scoring.signed(ours, seen)
            their_error = scoring.signed(theirs, seen)
            if ours_error is not None and their_error is not None:
                errors[name][0].append(ours_error)
                errors[name][1].append(their_error)

    return ReferenceSummary(
        source=source,
        max_compared_days=len(errors["max"][0]),
        published_max_mae_c=_rounded(scoring.mean_absolute(errors["max"][0])),
        reference_max_mae_c=_rounded(scoring.mean_absolute(errors["max"][1])),
        published_max_bias_c=_rounded(scoring.mean(errors["max"][0])),
        reference_max_bias_c=_rounded(scoring.mean(errors["max"][1])),
        published_max_rmse_c=_rounded(scoring.rmse(errors["max"][0])),
        reference_max_rmse_c=_rounded(scoring.rmse(errors["max"][1])),
        min_compared_days=len(errors["min"][0]),
        published_min_mae_c=_rounded(scoring.mean_absolute(errors["min"][0])),
        reference_min_mae_c=_rounded(scoring.mean_absolute(errors["min"][1])),
        published_min_bias_c=_rounded(scoring.mean(errors["min"][0])),
        reference_min_bias_c=_rounded(scoring.mean(errors["min"][1])),
        published_min_rmse_c=_rounded(scoring.rmse(errors["min"][0])),
        reference_min_rmse_c=_rounded(scoring.rmse(errors["min"][1])),
    )


def _float(value: Decimal | None) -> float | None:
    return None if value is None else float(value)


def _rounded(value: float | None) -> float | None:
    return None if value is None else round(value, 3)


def _value_scores(
    days: Iterable[tuple[Decimal | None, Decimal | None, Decimal | None]],
    within: float,
) -> ValueScores:
    """Scores of ``(forecast, observed, persistence)`` days."""
    errors: list[float] = []
    both: list[tuple[float, float]] = []
    for forecast, observed, persistence in days:
        ours = scoring.signed(forecast, observed)
        theirs = scoring.signed(persistence, observed)
        if ours is not None:
            errors.append(ours)
            if theirs is not None:
                both.append((ours, theirs))
    compared = scoring.mean_absolute([ours for ours, _ in both])
    persisted = scoring.mean_absolute([theirs for _, theirs in both])
    return ValueScores(
        days=len(errors),
        small_sample=len(errors) < scoring.SMALL_SAMPLE_DAYS,
        bias=_rounded(scoring.mean(errors)),
        mae=_rounded(scoring.mean_absolute(errors)),
        rmse=_rounded(scoring.rmse(errors)),
        within=within,
        share_within=_rounded(scoring.share_within(errors, within)),
        compared_days=len(both),
        compared_small_sample=len(both) < scoring.SMALL_SAMPLE_DAYS,
        compared_mae=_rounded(compared),
        persistence_mae=_rounded(persisted),
        skill=_rounded(scoring.skill(compared, persisted)),
    )


def _rain_scores(outcomes: list[RainOutcome | None]) -> RainScores:
    counts = scoring.count(outcomes)
    days = sum(outcome is not None for outcome in outcomes)
    return RainScores(
        days=days,
        small_sample=days < scoring.SMALL_SAMPLE_DAYS,
        hits=counts.hits,
        misses=counts.misses,
        false_alarms=counts.false_alarms,
        correct_negatives=counts.correct_negatives,
        hit_rate=_rounded(scoring.hit_rate(counts)),
        false_alarm_ratio=_rounded(scoring.false_alarm_ratio(counts)),
        csi=_rounded(scoring.csi(counts)),
        frequency_bias=_rounded(scoring.frequency_bias(counts)),
        false_alarm_rate=_rounded(scoring.false_alarm_rate(counts)),
        peirce=_rounded(scoring.peirce(counts)),
    )


def _wind_kt(row: DailyScore) -> tuple[Decimal | None, Decimal | None]:
    """Forecast and observed speed; no observed one on a day with too few hours."""
    whole = row.wind_window_complete and scoring.whole_wind(row.observed_wind_hours)
    return (
        scoring.forecast_wind(row.forecast_wind_min_kt, row.forecast_wind_max_kt),
        row.observed_wind_max_kt if whole else None,
    )


def _direction_right(row: DailyScore) -> bool | None:
    if not row.wind_window_complete or not scoring.whole_wind(row.observed_wind_hours):
        return None
    return scoring.direction_right(
        (row.forecast_wind_from_deg, row.forecast_wind_to_deg),
        row.observed_wind_dir_deg,
        row.observed_wind_mean_kt,
    )


def _measures(rows: list[DailyScore]) -> VerificationMeasures:
    ours = [
        scoring.rain_outcome(row.forecast_rain, row.observed_rain_mm) for row in rows
    ]
    theirs = [
        scoring.rain_outcome(row.persistence_rain, row.observed_rain_mm) for row in rows
    ]
    both = [pair for pair in zip(ours, theirs, strict=True) if None not in pair]
    directions = [right for right in map(_direction_right, rows) if right is not None]
    return VerificationMeasures(
        maximum_c=_value_scores(
            ((r.forecast_max_c, r.observed_max_c, r.persistence_max_c) for r in rows),
            scoring.TEMPERATURE_WITHIN_C,
        ),
        minimum_c=_value_scores(
            ((r.forecast_min_c, r.observed_min_c, r.persistence_min_c) for r in rows),
            scoring.TEMPERATURE_WITHIN_C,
        ),
        tonight_minimum_c=_value_scores(
            (
                (
                    r.forecast_tonight_min_c,
                    r.observed_tonight_min_c,
                    r.persistence_tonight_min_c,
                )
                for r in rows
            ),
            scoring.TEMPERATURE_WITHIN_C,
        ),
        wind_kt=_value_scores(
            ((*_wind_kt(r), r.persistence_wind_max_kt) for r in rows),
            scoring.WIND_WITHIN_KT,
        ),
        wind_direction=DirectionScores(
            days=len(directions),
            small_sample=len(directions) < scoring.SMALL_SAMPLE_DAYS,
            within=scoring.DIRECTION_WITHIN_DEG,
            share_right=_rounded(scoring.mean([float(d) for d in directions])),
        ),
        rain=_rain_scores(ours),
        rain_compared=RainComparison(
            published=_rain_scores([pair[0] for pair in both]),
            persistence=_rain_scores([pair[1] for pair in both]),
        ),
        rain_shared_hours=scoring.RAIN_SHARED_HOURS,
        rain_not_given_days=sum(row.forecast_rain is None for row in rows),
    )


def _day_wind(row: DailyScore) -> DayWind:
    return DayWind(
        forecast_from_deg=row.forecast_wind_from_deg,
        forecast_to_deg=row.forecast_wind_to_deg,
        forecast_min_kt=_float(row.forecast_wind_min_kt),
        forecast_max_kt=_float(row.forecast_wind_max_kt),
        forecast_gust_kt=_float(row.forecast_gust_kt),
        observed_max_kt=_float(row.observed_wind_max_kt),
        observed_mean_kt=_float(row.observed_wind_mean_kt),
        observed_dir_deg=row.observed_wind_dir_deg,
        observed_hours=row.observed_wind_hours,
        window_complete=row.wind_window_complete,
        observed_gust_kt=_float(row.observed_gust_kt),
        error_kt=scoring.signed(*_wind_kt(row)),
        direction_right=_direction_right(row),
    )


def _reference_day(
    score: DailyScore, ref: ReferenceForecast | None
) -> ReferenceDay | None:
    if ref is None:
        return None
    return ReferenceDay(
        source=ref.source,
        issued_on=ref.issued_on,
        max_c=_float(ref.max_c),
        min_c=_float(ref.min_c),
        precipitation_mm=_float(ref.precipitation_mm),
        max_abs_error_c=_error(ref.max_c, score.observed_max_c),
        min_abs_error_c=_error(ref.min_c, score.observed_tonight_min_c),
    )


async def verification(
    session: AsyncSession, *, end: date, days: int
) -> ForecastVerification:
    """Read the scores once for the daily rows, waiting count and both summaries."""
    start = end - timedelta(days=days - 1)
    stored = (
        await session.scalars(
            select(DailyScore)
            .where(
                DailyScore.station_id == MBIA_STATION,
                DailyScore.day.between(start, end),
            )
            .order_by(DailyScore.day.desc())
        )
    ).all()
    # A row of older rules is about another period: left out until it is scored again.
    rows = [row for row in stored if row.method == scoring.METHOD]
    waiting_legacy = await session.scalar(
        select(func.count())
        .select_from(LegacyDailyScore)
        .where(
            LegacyDailyScore.station_id == MBIA_STATION,
            LegacyDailyScore.day.between(max(start, FIRST_SCORE_DAY), end),
            LegacyDailyScore.day.not_in([row.day for row in stored]),
        )
    )
    # The reference issued the Grenada day before its target: the same lead as the
    # published evening outlook. A later issue never stands in for it.
    one_day = timedelta(days=1)
    by_source: dict[str, dict[date, ReferenceForecast]] = {
        open_meteo.SOURCE: {},
        open_meteo.ECMWF_SOURCE: {},
    }
    for row in (
        await session.execute(
            select(ReferenceForecast).where(
                ReferenceForecast.source.in_(list(by_source)),
                ReferenceForecast.station_id == MBIA_STATION,
                ReferenceForecast.day.between(start, end),
            )
        )
    ).scalars():
        if row.issued_on == row.day - one_day:
            by_source[row.source][row.day] = row
    reference = by_source[open_meteo.SOURCE]
    ecmwf = by_source[open_meteo.ECMWF_SOURCE]
    listed = [
        VerificationDay(
            day=row.day,
            forecast_published_at=row.forecast_published_at,
            forecast_revision=row.forecast_revision,
            forecast_max_c=_float(row.forecast_max_c),
            forecast_min_c=_float(row.forecast_min_c),
            forecast_rain=row.forecast_rain,
            observed_max_c=_float(row.observed_max_c),
            observed_min_c=_float(row.observed_min_c),
            observed_rain_mm=_float(row.observed_rain_mm),
            # Use the stored temperatures even for rows written before errors were
            # calculated at the same precision.
            max_abs_error_c=_error(row.forecast_max_c, row.observed_max_c),
            min_abs_error_c=_error(row.forecast_min_c, row.observed_min_c),
            rain_outcome=RainOutcome(row.rain_outcome) if row.rain_outcome else None,
            forecast_tonight_min_c=_float(row.forecast_tonight_min_c),
            observed_tonight_min_c=_float(row.observed_tonight_min_c),
            wind=_day_wind(row),
            reference=_reference_day(row, reference.get(row.day)),
            ecmwf_reference=_reference_day(row, ecmwf.get(row.day)),
        )
        for row in rows
    ]
    measures = _measures(rows)
    outcomes = [day.rain_outcome for day in listed]
    counts = scoring.count(outcomes)
    summary = VerificationSummary(
        days_with_forecast=len(rows),
        max_scored_days=measures.maximum_c.days,
        max_mae_c=measures.maximum_c.mae,
        min_scored_days=measures.minimum_c.days,
        min_mae_c=measures.minimum_c.mae,
        rain_scored_days=sum(outcome is not None for outcome in outcomes),
        hits=counts.hits,
        misses=counts.misses,
        false_alarms=counts.false_alarms,
        correct_negatives=counts.correct_negatives,
        hit_rate=_rounded(scoring.hit_rate(counts)),
        false_alarm_ratio=_rounded(scoring.false_alarm_ratio(counts)),
        csi=_rounded(scoring.csi(counts)),
        reference=_reference_summary(rows, reference, open_meteo.SOURCE),
        ecmwf_reference=_reference_summary(rows, ecmwf, open_meteo.ECMWF_SOURCE),
        measures=measures,
    )
    return ForecastVerification(
        station_id=MBIA_STATION,
        start=start,
        end=end,
        basis=BASIS,
        summary=summary,
        days=listed,
        waiting_days=len(stored) - len(rows) + (waiting_legacy or 0),
    )
