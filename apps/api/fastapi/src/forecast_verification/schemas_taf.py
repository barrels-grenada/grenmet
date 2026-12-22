"""Response bodies of the TAF verification route.

Hours are forecast hours: with four TAFs a day each hour of weather is covered by up
to four TAFs and counts once for each, as in Aviation Verify. A rate runs from 0 to 1
and is null when there was nothing to count.
"""

from datetime import date

from src.models import BaseModel

from .taf.conditions import TafPhenomenon
from .taf.groups import TafGroupElement


class TafCategoryScore(BaseModel):
    """One ceiling, visibility or flight category."""

    #: 1 is the worst for a pilot.
    category: int
    label: str
    hours_observed: float
    hours_forecast: float
    hours_hit: float
    #: Hits over hours observed.
    pod: float | None
    #: Hours forecast but not observed, over hours forecast.
    far: float | None
    csi: float | None


class TafCategoryScores(BaseModel):
    hours: float
    #: Hours in the right category over all hours.
    correct_rate: float | None
    #: Hours two or more categories out (two VFR ceilings never count as one).
    bust_rate: float | None
    categories: list[TafCategoryScore]


class TafHitScore(BaseModel):
    hours: float
    hit_rate: float | None


class TafEventScore(BaseModel):
    """Something that happens or does not: rain, a gust, light wind."""

    hours_observed: float
    hours_hit: float
    false_alarm_hours: float
    pod: float | None
    far: float | None
    csi: float | None


class TafGustScore(TafEventScore):
    #: Of the hours hit: the forecast gust was within 10 knots.
    speed_right_rate: float | None


class TafWeatherScore(TafEventScore):
    phenomenon: TafPhenomenon


class TafScore(BaseModel):
    ceiling: TafCategoryScores
    visibility: TafCategoryScores
    flight_category: TafCategoryScores
    #: Within 30 degrees, for observed winds above 5 knots with a direction.
    wind_direction: TafHitScore
    #: Within 8 knots, for observed winds above 6 knots.
    wind_speed: TafHitScore
    #: Direction and speed right together, light winds included.
    wind: TafHitScore
    light_wind: TafEventScore
    gusts: TafGustScore
    weather: list[TafWeatherScore]


class TafProjectionScore(BaseModel):
    """The score of one stretch of the forecast, in hours after validity began."""

    from_hour: int
    to_hour: int
    score: TafScore


class TafTempoScore(BaseModel):
    """How TEMPO groups fared for one element, over the hours they were in force.

    Weather is counted once for each phenomenon, so its hours can be up to three times
    those of the groups. The justified, should-be-prevailing, benign and hurt rates add
    up to 1, apart from rounding."""

    element: TafGroupElement
    hours: float
    #: Conditions varied enough for a TEMPO group.
    justified_rate: float | None
    #: Of the justified hours: TEMPO was closer than the prevailing forecast and right.
    hit_rate: float | None
    #: Of the justified hours: TEMPO was closer, though not right.
    improved_rate: float | None
    #: Conditions did not vary and TEMPO was closer: it should have been prevailing.
    should_be_prevailing_rate: float | None
    #: Not needed, and it promised better conditions, so no harm was done.
    benign_rate: float | None
    #: Not needed, and it made the pilot plan for worse conditions.
    hurt_rate: float | None


class TafProbScore(BaseModel):
    """How PROB groups fared for one element other than weather."""

    element: TafGroupElement
    hours: float
    verified_rate: float | None
    #: The same, over the hours when the weather the group names was observed.
    verified_with_weather_rate: float | None
    improved_rate: float | None
    hurt_rate: float | None


class TafProbWeatherScore(BaseModel):
    phenomenon: TafPhenomenon
    hours: float
    #: For a PROB30 or PROB40 group this should be near 0.3 to 0.4.
    verified_rate: float | None


class TafCoverage(BaseModel):
    tafs_expected: int
    tafs_scored: int
    #: TAFs whose text could not be read; they are left out, never guessed at.
    tafs_unreadable: int
    #: METARs and SPECIs that say nothing: NIL, slashes only, or no part could be read.
    reports_unreadable: int
    #: Share of the forecast hours that a METAR or SPECI covers.
    observed_rate: float | None


class TafVerification(BaseModel):
    aerodrome: str
    start: date
    end: date
    #: Only TAFs valid from this UTC hour; null for all.
    start_hour: int | None
    #: Whether TEMPO and PROB groups took part in the score.
    tempo_prob_included: bool
    #: What is compared, and what is left out.
    basis: str
    coverage: TafCoverage
    overall: TafScore
    projections: list[TafProjectionScore]
    tempo: list[TafTempoScore]
    prob: list[TafProbScore]
    prob_weather: list[TafProbWeatherScore]
