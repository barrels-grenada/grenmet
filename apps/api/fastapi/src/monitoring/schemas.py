"""Response shapes of the monitoring freshness report (counts and times only)."""

from __future__ import annotations

from enum import Enum

from pydantic import ConfigDict, Field

from src.models import BaseModel, UtcDateTime

# Codes only. The phone apps send no message, stack, URL, scanned value or user.
CLIENT_ERROR_AREA = r"^[a-z][a-z0-9-]{1,39}$"
CLIENT_ERROR_CLASS = r"^[A-Za-z_][A-Za-z0-9_]{0,63}$"
CLIENT_ERROR_DIGEST = r"^[0-9a-f]{8,64}$"
CLIENT_ERROR_RELEASE = r"^[A-Za-z0-9._+-]{1,32}$"
CLIENT_ERROR_REPORT_ID = r"^[A-Za-z0-9-]{8,64}$"


class FeedStatus(str, Enum):
    """fresh: last success within its window. stale: older than the window.
    never: no success recorded yet. unknown: telemetry off or Redis unreachable.
    disabled: the feed's flag is off, so it is not expected to run.

    Shared with ``JobFreshness``. A job is never ``disabled``: every tracked job is
    scheduled, and whether it alerts is a separate field.
    """

    FRESH = "fresh"
    STALE = "stale"
    NEVER = "never"
    UNKNOWN = "unknown"
    DISABLED = "disabled"


class FeedFreshness(BaseModel):
    name: str
    status: FeedStatus
    enabled: bool
    last_success_at: UtcDateTime | None
    max_age_minutes: int


class JobFreshness(BaseModel):
    """A scheduled worker job's last success, against the window its schedule allows.

    Shares ``FeedStatus`` with the feeds above: the five states mean the same thing
    for a job, and renaming that enum would break the generated client.
    """

    name: str
    status: FeedStatus
    #: True when staleness turns the report and the probe red. A reported-only job
    #: is shown on the monitoring screen but never wakes anyone.
    alerts: bool
    last_success_at: UtcDateTime | None
    max_age_minutes: int


class EmailOutboxBacklog(BaseModel):
    pending: int
    stale_pending: int
    #: Emails lost in the last ``dead_window_hours``: every try failed, or their
    #: useful time ran out.
    dead_last_window: int
    dead_last_hour: int
    #: Those of ``dead_last_window`` that carried a weather warning.
    lost_warnings: int
    dead_window_hours: int
    stale_after_minutes: int


class FreshnessReport(BaseModel):
    healthy: bool
    checked_at: UtcDateTime
    telemetry_available: bool
    feeds: list[FeedFreshness]
    jobs: list[JobFreshness]
    email_outbox: EmailOutboxBacklog


class ProbeReport(BaseModel):
    """The uptime probe answer: a verdict and failing check names, nothing personal.

    Failing names look like ``feed:cap_feeds``, ``job:enqueue_booking_reminders``,
    ``telemetry``, ``email_outbox.stale_pending``, ``email_outbox.lost_warnings``,
    ``email_outbox.dead_last_hour`` or ``email_outbox.dead_last_window``.
    """

    healthy: bool
    checked_at: UtcDateTime
    failing_checks: list[str]


class ClientErrorApp(str, Enum):
    """Phone apps that report client errors: the old and the new scanner name (#2851)."""

    PRINTIX = "printix"
    EVENTS_SCANNER = "events-scanner"


class ClientErrorReport(BaseModel):
    """One error a phone app caught, sent once per coalesced group (ADR-0037).

    Unknown fields are refused. ``occurred_at`` is checked against the clock in
    the service (within the last 24 hours, not in the future).
    """

    model_config = ConfigDict(extra="forbid")

    app: ClientErrorApp
    area: str = Field(pattern=CLIENT_ERROR_AREA, max_length=40)
    error_class: str = Field(pattern=CLIENT_ERROR_CLASS, max_length=64)
    digest: str | None = Field(default=None, pattern=CLIENT_ERROR_DIGEST)
    occurred_at: UtcDateTime
    release: str | None = Field(default=None, pattern=CLIENT_ERROR_RELEASE)
    count: int = Field(ge=1, le=50)
    # Chosen by the app once per queued report and reused on every retry, so the
    # server can recognise a repeat. Never shown, tagged or forwarded.
    id: str | None = Field(default=None, pattern=CLIENT_ERROR_REPORT_ID)
