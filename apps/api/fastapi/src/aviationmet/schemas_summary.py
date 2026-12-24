"""Bodies of the public aerodrome weather route and the AI summary (ADR-0025 zone ``public``).

``SummaryText`` is also the structured-output schema sent to the model, so the limits
here are the limits the model is held to. The public never sees a summary without the
official reports beside it.
"""

from enum import Enum

from pydantic import Field

from src.models import BaseModel, UtcDateTime

HEADLINE_MAX = 120


class SummaryStatus(str, Enum):
    """Why ``summary`` is or is not there."""

    OFF = "off"  # switched off, or a report is missing or expired
    PENDING = "pending"  # being written; the next read of the page may have it
    READY = "ready"
    UNAVAILABLE = "unavailable"  # refused, rejected, failed or over the daily limit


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
    last_metar_at: UtcDateTime | None = Field(
        default=None,
        description=(
            "Only when `metar` is null: when the last METAR or SPECI was observed. "
            "Null too when none of the last 30 days is known."
        ),
    )
    metar_readable: bool = Field(
        default=True,
        description=(
            "False when the observations could not be read: a null `metar` then does "
            "not mean that none was made."
        ),
    )
    as_of: UtcDateTime | None = Field(
        default=None,
        description=(
            "The server's time of this answer. Count the age of a report from it, not "
            "from the clock of the reader's computer."
        ),
    )
    taf: AerodromeReportPublic | None = Field(
        description="The current issued TAF or AMD; null when none is current."
    )
    summary_status: SummaryStatus = Field(
        description=(
            "`ready` with a summary; `pending` while it is being written (reports "
            "are returned at once, never held back); `off` when the feature is off "
            "or a report is missing or expired; `unavailable` when no summary could "
            "be made for these reports."
        )
    )
    summary: PlainSummary | None = Field(
        description=(
            "Plain-language summary written by AI from the two reports above. Null "
            "when the feature is off, a report is missing or expired, the daily "
            "limit is reached, or the model's answer failed a check. Never for "
            "flight planning."
        )
    )
