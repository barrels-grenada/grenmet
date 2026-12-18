"""Response bodies of the forecast verification read route."""

from datetime import date

from src.models import BaseModel, UtcDateTime

from .models import RainOutcome


class ReferenceDay(BaseModel):
    """What a free global model said for the day, issued the day before.

    Shown beside the published forecast, never in place of it. Errors are against
    the same approved observation; null when either side is missing."""

    source: str
    issued_on: date
    max_c: float | None
    min_c: float | None
    precipitation_mm: float | None
    max_abs_error_c: float | None
    min_abs_error_c: float | None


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
    #: The reference model for the same day; null when none was stored.
    reference: ReferenceDay | None = None
    #: ECMWF IFS for the same day, issued the day before; null when none was stored.
    ecmwf_reference: ReferenceDay | None = None


class ReferenceSummary(BaseModel):
    """Our forecast and the reference over the same days only.

    Each pair of mean errors covers the days where both forecasts have an error, so
    the two are comparable. A mean is null when no such day exists."""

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


class ForecastVerification(BaseModel):
    station_id: str
    start: date
    end: date
    #: What the comparison does and does not show.
    basis: str
    summary: VerificationSummary
    days: list[VerificationDay]
