"""Score published forecasts against approved observations, and read the scores.

Service functions flush and never commit; the caller owns the transaction.
"""

import logging
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from src import verification_sources
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA

from . import scoring
from .models import DailyScore, RainOutcome
from .schemas import ForecastVerification, VerificationDay, VerificationSummary

logger = logging.getLogger(__name__)

#: The one station of the first slice: Maurice Bishop International Airport.
MBIA_STATION = "78958"
#: Days back the nightly job rescores, so a late approval fills in its day.
RESCORE_DAYS = 7
#: The longest range one read may ask for.
MAX_DAYS = 90
DEFAULT_DAYS = 30
BASIS = (
    "The published forecast is national; the observation is the approved eRegister "
    "record at MBIA (78958). Scores show how the national forecast fared at the "
    "airport, not how accurate it is across Grenada. The forecast matched is the "
    "evening outlook of the day before, as last published before the day began. "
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


def _float(value: Decimal | None) -> float | None:
    return None if value is None else float(value)


def _rounded(value: float | None) -> float | None:
    return None if value is None else round(value, 3)


async def verification(
    session: AsyncSession, *, end: date, days: int
) -> ForecastVerification:
    """The scored days ending ``end`` and their summary (aggregated in SQL)."""
    start = end - timedelta(days=days - 1)
    window = (DailyScore.station_id == MBIA_STATION, DailyScore.day.between(start, end))
    rows = (
        await session.execute(
            select(DailyScore).where(*window).order_by(DailyScore.day.desc())
        )
    ).scalars()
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
    )
    return ForecastVerification(
        station_id=MBIA_STATION,
        start=start,
        end=end,
        basis=BASIS,
        summary=summary,
        days=listed,
    )
