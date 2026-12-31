"""Bodies of the record of sent METARs, SPECIs and TAFs."""

from pydantic import Field

from src.models import BaseModel, TextInput, UtcDateTime

from .models import ReportChannel, ReportKind


class SentReportCreate(TextInput):
    kind: ReportKind
    for_at: UtcDateTime = Field(
        description=(
            "Which report: the hour of a METAR, the time of a SPECI, or the start of "
            "a TAF's validity"
        )
    )
    channel: ReportChannel = ReportChannel.EDIS
    sent_at: UtcDateTime | None = Field(
        description="Null only in a correction: it was not sent after all"
    )
    replaces_id: str | None = Field(
        max_length=100,
        description=(
            "The newest entry for this report and channel that the writer saw, or null "
            "when there was none. A newer one is a 409."
        ),
    )


class SentReportPublic(BaseModel):
    id: str
    kind: ReportKind
    for_at: UtcDateTime
    channel: ReportChannel
    sent_at: UtcDateTime | None
    created_at: UtcDateTime
    #: Null once the name is removed, or for an account without one.
    created_by_name: str | None
    #: The entry that this one corrected, if any.
    replaces_id: str | None


class FoundReportPublic(BaseModel):
    kind: ReportKind
    for_at: UtcDateTime
    text: str
    #: When it arrived at aviationweather.gov, if that site says so.
    received_at: UtcDateTime | None
    #: When it was first seen there; the system looks every ten minutes.
    found_at: UtcDateTime
    #: The words of a TAF that others cannot read by machine, such as "2500/ 2502".
    unreadable: str | None


class AnsweredTime(BaseModel):
    """A time without a pause in which the public site answered."""

    first: UtcDateTime
    last: UtcDateTime


class ShiftReports(BaseModel):
    """What left the office. A report not found means something only when it was looked
    for: an empty list when the site never answered."""

    #: The last two days, oldest first. Each answer lists the reports of a day.
    metar_answered: list[AnsweredTime]
    #: The last two days, oldest first. The site shows only the newest TAF, so one of
    #: another time may have come and gone unseen.
    taf_answered: list[AnsweredTime]
    found: list[FoundReportPublic]
    #: Every entry, oldest first; the newest for a report and channel counts.
    sent: list[SentReportPublic]


class ShiftReportsPage(ShiftReports):
    #: Whether the caller may record that a report was sent.
    can_record: bool
