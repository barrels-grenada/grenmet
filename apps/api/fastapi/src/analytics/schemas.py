"""Request and response bodies of the organisation analytics dashboard."""

from datetime import date

from pydantic import Field

from src.models import BaseModel


class AnalyticsDayCount(BaseModel):
    day: date
    #: ``null`` when the count is under 5: withheld, never rounded or merged.
    count: int | None


class AnalyticsEventTotal(BaseModel):
    """One event (and dimension value) over the range. Counts only."""

    app: str
    event: str
    dimension_name: str
    dimension_value: str
    #: Sum of the days shown; withheld days add nothing.
    total: int
    days: list[AnalyticsDayCount]


class AnalyticsDashboard(BaseModel):
    start: date
    end: date
    events: list[AnalyticsEventTotal]
    #: Counts under 5 are never shown day by day (ADR-0075 decision 3).
    small_count_threshold: int = Field(ge=1)


class AnalyticsDashboardSwitch(BaseModel):
    enabled: bool


class AnalyticsDashboardSwitchPublic(BaseModel):
    enabled: bool
