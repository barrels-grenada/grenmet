"""Response bodies of the forecast verification read route."""

from datetime import date

from src.models import BaseModel, UtcDateTime

from . import scoring
from .models import RainOutcome


class ReferenceDay(BaseModel):
    """What a free global model said for the day, issued the day before.

    Shown beside the published forecast, never in place of it. Errors are against
    the same approved observation; null when either side is missing. The minimum has no
    error yet: the model's is from midnight to midnight, ours of another period."""

    source: str
    issued_on: date
    max_c: float | None
    min_c: float | None
    precipitation_mm: float | None
    max_abs_error_c: float | None
    min_abs_error_c: float | None


class DayWind(BaseModel):
    """Forecast and observed wind of a day: knots, and degrees it comes from.

    The error is the upper end of the forecast range minus the highest hourly wind
    (ten minute means); null on a day with too few approved hours. Gusts are shown,
    never scored: a day without a keyed gust is not a day without gusts."""

    forecast_from_deg: int | None
    forecast_to_deg: int | None
    forecast_min_kt: float | None
    forecast_max_kt: float | None
    forecast_gust_kt: float | None
    observed_max_kt: float | None
    observed_mean_kt: float | None
    observed_dir_deg: int | None
    observed_hours: int | None
    observed_gust_kt: float | None
    error_kt: float | None
    direction_right: bool | None
    #: Minimum number of approved hours needed to score the day's wind.
    required_hours: int = scoring.WIND_HOURS_MIN
    window_complete: bool = True


class VerificationDay(BaseModel):
    """One day: the forecast matched, the approved observation and the errors.

    A field is null when it was not forecast, not recorded or not yet approved; a
    missing observation is never scored as zero or as a correct forecast."""

    day: date
    forecast_published_at: UtcDateTime
    forecast_revision: int
    forecast_max_c: float | None
    forecast_min_c: float | None
    forecast_rain: bool | None
    observed_max_c: float | None
    observed_min_c: float | None
    observed_rain_mm: float | None
    max_abs_error_c: float | None
    min_abs_error_c: float | None
    rain_outcome: RainOutcome | None
    #: The night before the day, from the last version saved before 20:00. The other
    #: minimum is the lowest of the day's own 24 hours.
    forecast_tonight_min_c: float | None = None
    observed_tonight_min_c: float | None = None
    wind: DayWind | None = None
    #: The reference model for the same day; null when none was stored.
    reference: ReferenceDay | None = None
    #: ECMWF IFS for the same day, issued the day before; null when none was stored.
    ecmwf_reference: ReferenceDay | None = None


class ReferenceSummary(BaseModel):
    """Our forecast and the reference over the same days only.

    Each pair of mean errors covers the days where both forecasts have an error, so
    the two are comparable. A mean is null when no such day exists. Only the maximum is
    compared for now: a model's minimum covers another period than ours."""

    source: str
    max_compared_days: int
    published_max_mae_c: float | None
    reference_max_mae_c: float | None
    #: Mean of forecast minus observed; positive means the forecast ran warm.
    published_max_bias_c: float | None = None
    reference_max_bias_c: float | None = None
    published_max_rmse_c: float | None = None
    reference_max_rmse_c: float | None = None
    min_compared_days: int
    published_min_mae_c: float | None
    reference_min_mae_c: float | None
    published_min_bias_c: float | None = None
    reference_min_bias_c: float | None = None
    published_min_rmse_c: float | None = None
    reference_min_rmse_c: float | None = None


class ValueScores(BaseModel):
    """Measures of a value over the days that have both sides; null when none has.

    Errors are forecast minus observed. ``skill`` is 1 minus our mean absolute error
    over that of persistence, over the days both have. Persistence is the maximum of the
    day the forecast was made, the night that ended on it, and for the other values the
    last whole period that ended on it: 1 is perfect, 0 is no better than persistence."""

    days: int
    small_sample: bool
    bias: float | None
    mae: float | None
    rmse: float | None
    within: float
    share_within: float | None
    compared_days: int
    #: Whether the skill rests on few days, however many the other measures have.
    compared_small_sample: bool
    compared_mae: float | None
    persistence_mae: float | None
    skill: float | None


class RainScores(BaseModel):
    """The rain table of one forecast and its rates; a rate without days is null."""

    days: int
    small_sample: bool
    hits: int
    misses: int
    false_alarms: int
    correct_negatives: int
    hit_rate: float | None
    false_alarm_ratio: float | None
    csi: float | None
    frequency_bias: float | None
    false_alarm_rate: float | None
    peirce: float | None


class RainComparison(BaseModel):
    """Our forecast and persistence (the last total known in the evening before),
    over the days both have."""

    published: RainScores
    persistence: RainScores


class DirectionScores(BaseModel):
    days: int
    small_sample: bool
    #: Degrees outside the forecast sector that still count as right.
    within: int
    share_right: float | None


class VerificationMeasures(BaseModel):
    """All measures of the days asked for, each with its own number of days."""

    maximum_c: ValueScores
    minimum_c: ValueScores
    tonight_minimum_c: ValueScores
    wind_kt: ValueScores
    wind_direction: DirectionScores
    rain: RainScores
    rain_compared: RainComparison
    #: Hours the observed rain total shares with the 24 hours of the forecast.
    rain_shared_hours: int
    #: Days whose forecast gave no chance of rain: not scored for rain.
    rain_not_given_days: int


class VerificationSummary(BaseModel):
    """Scores over the days asked for; a rate is null when its denominator is zero."""

    days_with_forecast: int
    max_scored_days: int
    max_mae_c: float | None
    min_scored_days: int
    min_mae_c: float | None
    rain_scored_days: int
    hits: int
    misses: int
    false_alarms: int
    correct_negatives: int
    hit_rate: float | None
    false_alarm_ratio: float | None
    csi: float | None
    #: Null while no reference forecast is stored for the window.
    reference: ReferenceSummary | None = None
    #: The same comparison against ECMWF IFS; null while none is stored.
    ecmwf_reference: ReferenceSummary | None = None
    measures: VerificationMeasures


class ForecastVerification(BaseModel):
    station_id: str
    start: date
    end: date
    #: What the comparison does and does not show.
    basis: str
    summary: VerificationSummary
    days: list[VerificationDay]
    #: Days whose stored score follows older rules: left out until the next nightly run.
    waiting_days: int = 0
