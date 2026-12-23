"""Score published forecasts against approved observations, and read the scores.

Service functions flush and never commit; the caller owns the transaction.
"""

import logging
import math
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

from . import open_meteo, scoring
from .config import ReferenceConfig, reference_settings
from .models import DailyScore, RainOutcome, ReferenceFetch, ReferenceForecast
from .schemas import (
    ForecastVerification,
    ReferenceDay,
    ReferenceSummary,
    VerificationDay,
    VerificationSummary,
)

logger = logging.getLogger(__name__)

#: The one station of the first slice: Maurice Bishop International Airport.
MBIA_STATION = "78958"
#: Days back the nightly job rescores, so a late approval fills in its day.
RESCORE_DAYS = 7
#: The longest range one read may ask for.
MAX_DAYS = 90
DEFAULT_DAYS = 30
BASIS = (
    "The published forecast is national; the observation is the approved wxRegister "
    "record at MBIA (78958). Scores show how the national forecast fared at the "
    "airport, not how accurate it is across Grenada. The forecast matched is the "
    "evening outlook of the day before, as last published before the day began; a "
    "day runs from midnight to midnight in Grenada. "
    "Rain is a 24 hour total of 0.2 mm or more; the forecast calls for rain on "
    "Medium or High, or 50 % and over (provisional until GMS defines the event). "
    "A day with no approved record of a value has no score for it."
)


def grenada_today() -> date:
    return datetime.now(UTC).astimezone(GRENADA).date()


def _naive_utc(moment: datetime) -> datetime:
    return moment.astimezone(UTC).replace(tzinfo=None)


async def score_recent(session: AsyncSession, *, today: date) -> int:
    """Score the ``RESCORE_DAYS`` days before ``today`` (Grenada); safe to rerun.

    Today is left out: its observations are not all in. Returns the days written."""
    last = today - timedelta(days=1)
    first = today - timedelta(days=RESCORE_DAYS)
    if not verification_sources.sources_ready():
        logger.warning(
            "Forecast verification has no source registered",
            extra={"area": "forecast_verification"},
        )
        return 0
    # Both sources read other databases: call them before this session begins.
    forecasts = await verification_sources.forecast_days(first, last)
    observed = {
        row.day: row
        for row in await verification_sources.observed_days(MBIA_STATION, first, last)
    }
    values = []
    for forecast in forecasts:
        scored = scoring.score_day(forecast, observed.get(forecast.day))
        seen = observed.get(forecast.day)
        values.append(
            {
                "station_id": MBIA_STATION,
                "day": forecast.day,
                "forecast_product_id": forecast.product_id,
                "forecast_revision": forecast.revision,
                "forecast_published_at": _naive_utc(forecast.published_at),
                "forecast_max_c": forecast.max_c,
                "forecast_min_c": forecast.min_c,
                "forecast_rain": forecast.rain_expected,
                "observed_max_c": seen.max_c if seen else None,
                "observed_min_c": seen.min_c if seen else None,
                "observed_rain_mm": seen.rain_mm if seen else None,
                "max_abs_error_c": scored.max_abs_error_c,
                "min_abs_error_c": scored.min_abs_error_c,
                "rain_outcome": scored.rain_outcome.value
                if scored.rain_outcome
                else None,
                "scored_at": utc_now(),
            }
        )
    if not values:
        return 0
    statement = insert(DailyScore).values(values)
    statement = statement.on_conflict_do_update(
        index_elements=[DailyScore.station_id, DailyScore.day],
        set_={
            column.name: statement.excluded[column.name]
            for column in DailyScore.__table__.columns
            if column.name not in {"station_id", "day"}
        },
    )
    await session.execute(statement)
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


def _signed(forecast: Decimal | None, observed: Decimal | None) -> float | None:
    """Forecast minus observed: positive means the forecast ran warm."""
    if forecast is None or observed is None:
        return None
    return float(forecast - observed)


def _mean(values: list[float]) -> float | None:
    return round(sum(values) / len(values), 3) if values else None


def _rmse(values: list[float]) -> float | None:
    if not values:
        return None
    return round(math.sqrt(sum(v * v for v in values) / len(values)), 3)


def _reference_summary(
    rows: list[DailyScore], reference: dict[date, ReferenceForecast], source: str
) -> ReferenceSummary | None:
    """Bias, MAE and RMSE of both forecasts over the days where both have one."""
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
            ("min", row.forecast_min_c, ref.min_c, row.observed_min_c),
        ):
            ours_error = _signed(ours, seen)
            their_error = _signed(theirs, seen)
            if ours_error is not None and their_error is not None:
                errors[name][0].append(ours_error)
                errors[name][1].append(their_error)

    def absolute(values: list[float]) -> list[float]:
        return [abs(v) for v in values]

    return ReferenceSummary(
        source=source,
        max_compared_days=len(errors["max"][0]),
        published_max_mae_c=_mean(absolute(errors["max"][0])),
        reference_max_mae_c=_mean(absolute(errors["max"][1])),
        published_max_bias_c=_mean(errors["max"][0]),
        reference_max_bias_c=_mean(errors["max"][1]),
        published_max_rmse_c=_rmse(errors["max"][0]),
        reference_max_rmse_c=_rmse(errors["max"][1]),
        min_compared_days=len(errors["min"][0]),
        published_min_mae_c=_mean(absolute(errors["min"][0])),
        reference_min_mae_c=_mean(absolute(errors["min"][1])),
        published_min_bias_c=_mean(errors["min"][0]),
        reference_min_bias_c=_mean(errors["min"][1]),
        published_min_rmse_c=_rmse(errors["min"][0]),
        reference_min_rmse_c=_rmse(errors["min"][1]),
    )


def _float(value: Decimal | None) -> float | None:
    return None if value is None else float(value)


def _rounded(value: float | None) -> float | None:
    return None if value is None else round(value, 3)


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
        min_abs_error_c=_error(ref.min_c, score.observed_min_c),
    )


async def verification(
    session: AsyncSession, *, end: date, days: int
) -> ForecastVerification:
    """The scored days ending ``end`` and their summary (aggregated in SQL)."""
    start = end - timedelta(days=days - 1)
    window = (DailyScore.station_id == MBIA_STATION, DailyScore.day.between(start, end))
    rows = list(
        (
            await session.execute(
                select(DailyScore).where(*window).order_by(DailyScore.day.desc())
            )
        ).scalars()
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
            max_abs_error_c=_float(row.max_abs_error_c),
            min_abs_error_c=_float(row.min_abs_error_c),
            rain_outcome=RainOutcome(row.rain_outcome) if row.rain_outcome else None,
            reference=_reference_day(row, reference.get(row.day)),
            ecmwf_reference=_reference_day(row, ecmwf.get(row.day)),
        )
        for row in rows
    ]
    totals = tuple(
        (
            await session.execute(
                select(
                    func.count(),
                    func.count(DailyScore.max_abs_error_c),
                    func.avg(DailyScore.max_abs_error_c),
                    func.count(DailyScore.min_abs_error_c),
                    func.avg(DailyScore.min_abs_error_c),
                    *(
                        func.count().filter(DailyScore.rain_outcome == outcome.value)
                        for outcome in (
                            RainOutcome.HIT,
                            RainOutcome.MISS,
                            RainOutcome.FALSE_ALARM,
                            RainOutcome.CORRECT_NEGATIVE,
                        )
                    ),
                ).where(*window)
            )
        ).one()
    )
    counts = scoring.Counts(*totals[5:9])
    summary = VerificationSummary(
        days_with_forecast=totals[0],
        max_scored_days=totals[1],
        max_mae_c=_rounded(_float(totals[2])),
        min_scored_days=totals[3],
        min_mae_c=_rounded(_float(totals[4])),
        rain_scored_days=sum(totals[5:9]),
        hits=counts.hits,
        misses=counts.misses,
        false_alarms=counts.false_alarms,
        correct_negatives=counts.correct_negatives,
        hit_rate=_rounded(scoring.hit_rate(counts)),
        false_alarm_ratio=_rounded(scoring.false_alarm_ratio(counts)),
        csi=_rounded(scoring.csi(counts)),
        reference=_reference_summary(rows, reference, open_meteo.SOURCE),
        ecmwf_reference=_reference_summary(rows, ecmwf, open_meteo.ECMWF_SOURCE),
    )
    return ForecastVerification(
        station_id=MBIA_STATION,
        start=start,
        end=end,
        basis=BASIS,
        summary=summary,
        days=listed,
    )
