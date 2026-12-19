"""Bodies of the public aerodrome weather route and the AI summary (ADR-0025 zone ``public``).

``SummaryText`` is also the structured-output schema sent to the model, so the limits
here are the limits the model is held to. The public never sees a summary without the
official reports beside it.
"""

from pydantic import Field

from src.models import BaseModel, UtcDateTime

HEADLINE_MAX = 120


class SummaryText(BaseModel):
    """What the model writes. Restates the report; adds no advice."""

    headline: str = Field(
        min_length=1,
        max_length=HEADLINE_MAX,
        description="One plain sentence on the weather now, at most 120 characters.",
    )
    now: str = Field(
        min_length=1,
        max_length=600,
        description="Current conditions from the METAR in plain English.",
    )
    next_hours: list[str] = Field(
        max_length=8,
        description="Changes the TAF forecasts, one short item each, in time order.",
    )
    hazards: list[str] = Field(
        max_length=8,
        description="Hazards the reports state (thunderstorm, low visibility); empty if none.",
    )


class PlainSummary(SummaryText):
    generated_at: UtcDateTime = Field(
        description="When the summary was written, not when the reports were issued."
    )


class AerodromeReportPublic(BaseModel):
    """One official report exactly as issued or observed."""

    text: str = Field(description="The coded report as issued; the official version.")
    reported_at: UtcDateTime = Field(
        description="TAF issue time, or METAR observation time."
    )
    valid_until: UtcDateTime = Field(
        description=(
            "TAF: end of validity. METAR: observation time plus 90 minutes, after "
            "which it is no longer current."
        )
    )


class AerodromeWeatherPublic(BaseModel):
    aerodrome: str = Field(description="ICAO location indicator.")
    metar: AerodromeReportPublic | None = Field(
        description="The current METAR or SPECI; null when none is current."
    )
    taf: AerodromeReportPublic | None = Field(
        description="The current issued TAF or AMD; null when none is current."
    )
    summary: PlainSummary | None = Field(
        description=(
            "Plain-language summary written by AI from the two reports above. Null "
            "when the feature is off, a report is missing or expired, the daily "
            "limit is reached, or the model's answer failed a check. Never for "
            "flight planning."
        )
    )
