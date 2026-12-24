"""Ingest freshness and email outbox backlog, read by staff.

Last successes come from Redis (``operational_metrics.feed_successes``); the email
backlog is counted in SQL on the platform outbox. Nothing here reads payloads,
recipients or error text.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import sentry_sdk
from fastapi import Request
from pydantic import ValidationError
from sentry_sdk.types import Event, Hint
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import operational_metrics
from src.environmental.config import environmental_settings
from src.flights.config import flights_settings
from src.notifications import transitions as mail_transitions
from src.notifications.config import notification_settings
from src.notifications.models import NotificationDelivery
from src.outbox import Outbox, OutboxStatus, is_stale
from src.utils.datetime import utc_now
from src.worker.config import worker_settings

from . import forward_budget
from .exceptions import ClientErrorRefusedError, ClientErrorTooLargeError
from .feeds import FeedRule, product_feeds
from .schemas import (
    ClientErrorReport,
    EmailOutboxBacklog,
    FeedFreshness,
    FeedStatus,
    FreshnessReport,
    JobFreshness,
    ProbeReport,
)

FRESHNESS_PERMISSION = "monitoring.freshness.read"
EMAIL_TOPICS = ("email.send", "email.deliver")
logger = logging.getLogger(__name__)

CLIENT_ERROR_MAX_BYTES = 2048
CLIENT_ERROR_MAX_AGE = timedelta(hours=24)
# A phone's clock can run a little ahead of the server; anything further is refused.
CLIENT_ERROR_CLOCK_SKEW = timedelta(minutes=5)


def feed_rules() -> tuple[FeedRule, ...]:
    """Platform feeds, then the feeds products registered."""
    # Windows are a little longer than each schedule so one late run is not an alert.
    return (
        FeedRule("cap_feeds", timedelta(minutes=20), lambda: True),
        FeedRule(
            "opensky_flights",
            timedelta(minutes=90),
            lambda: flights_settings.FLIGHTS_OPENSKY_ENABLED,
        ),
        FeedRule(
            "copernicus_marine",
            timedelta(hours=14),
            lambda: environmental_settings.marine_enabled,
        ),
        FeedRule(
            "copernicus_cams",
            timedelta(hours=14),
            lambda: environmental_settings.air_enabled,
        ),
        FeedRule(
            "nasa_power",
            timedelta(hours=50),
            lambda: environmental_settings.NASA_POWER_ENABLED,
        ),
        FeedRule(
            "nasa_eonet",
            timedelta(hours=8),
            lambda: environmental_settings.EONET_ENABLED,
        ),
        FeedRule(
            "usgs_quakes",
            timedelta(hours=3),
            lambda: environmental_settings.USGS_QUAKES_ENABLED,
        ),
        FeedRule(
            "noaa_swpc",
            timedelta(hours=1),
            lambda: environmental_settings.SWPC_ENABLED,
        ),
        # Product feeds (model guidance, wis2box publications) come from their
        # manifests (``feeds.register_feed``, #2873).
        *product_feeds(),
    )


@dataclass(frozen=True)
class JobRule:
    """How long a scheduled worker job may go without a success.

    ``alerts`` decides whether staleness turns the probe red. Every tracked job is
    reported either way, so the monitoring screen shows the lot; only the jobs a
    customer would notice stopping are worth waking someone for.
    """

    name: str
    max_age: timedelta
    alerts: bool


def job_rules() -> tuple[JobRule, ...]:
    """Windows are about twice each job's interval, so one late or slow run is not
    an alert. Schedules are in ``src/worker/main.py`` (and ``src/ticketing/register.py``
    for ``purge_scan_log``); keep the two in step.

    Sentry Crons already alerts on a missed run (``SENTRY_CRONS_ENABLED=true`` in
    production, and the worker gets a DSN), so this is a second, free path rather than
    the only one: it puts job health in the platform's own report, where staff see it
    without a Sentry login, and folds it into the Better Stack probe. It also still
    works if the Sentry plan or that variable changes.
    """
    return (
        # Every minute.
        JobRule("process_cap_jobs", timedelta(minutes=15), True),
        JobRule("send_notification_emails", timedelta(minutes=15), True),
        # Every five minutes.
        JobRule("ingest_cap_feeds", timedelta(minutes=20), False),
        JobRule("expire_cap_alerts", timedelta(minutes=20), True),
        JobRule("expire_unpaid_bookings", timedelta(minutes=20), True),
        JobRule("expire_pending_bookings", timedelta(minutes=20), True),
        # Hourly.
        JobRule("enqueue_booking_reminders", timedelta(minutes=135), True),
        JobRule("complete_finished_bookings", timedelta(minutes=135), True),
        JobRule("sweep_booking_uploads", timedelta(minutes=135), True),
        # Daily.
        JobRule("run_notification_sweeps", timedelta(hours=26), False),
        JobRule("evaluate_paused_businesses", timedelta(hours=26), False),
        JobRule("purge_scan_log", timedelta(hours=26), False),
    )


def job_status(
    rule: JobRule,
    *,
    last_success: datetime | None,
    now: datetime,
    telemetry_available: bool,
) -> FeedStatus:
    """A job's freshness. ``NEVER`` is not staleness: a job that has not run yet in a
    fresh environment, or since the last Redis flush, is unknown rather than broken,
    and ``failing_checks`` treats it that way.
    """
    if not telemetry_available:
        return FeedStatus.UNKNOWN
    if last_success is None:
        return FeedStatus.NEVER
    if now - _naive_utc(last_success) > rule.max_age:
        return FeedStatus.STALE
    return FeedStatus.FRESH


def feed_status(
    rule: FeedRule,
    *,
    last_success: datetime | None,
    now: datetime,
    telemetry_available: bool,
) -> FeedStatus:
    if not rule.enabled():
        return FeedStatus.DISABLED
    if not telemetry_available:
        return FeedStatus.UNKNOWN
    if last_success is None:
        return FeedStatus.NEVER
    if now - _naive_utc(last_success) > rule.max_age:
        return FeedStatus.STALE
    return FeedStatus.FRESH


def _naive_utc(value: datetime) -> datetime:
    """The codebase keeps naive UTC (``utc_now``); Redis values carry an offset."""
    if value.tzinfo is None:
        return value
    return value.astimezone(UTC).replace(tzinfo=None)


async def email_backlog(session: AsyncSession, *, now: datetime) -> EmailOutboxBacklog:
    """Pending, overdue and recently dead email rows on the platform outbox.

    The dead count also holds the in-app notification emails given up after their last
    attempt: their own drain sends them, so they never have an outbox row. One the
    provider refused before that is not a fault of ours and is not counted, as on the
    outbox; one refused at the very last attempt is."""
    stale_after = now - timedelta(minutes=worker_settings.OUTBOX_STALE_MINUTES)
    dead_since = now - timedelta(hours=worker_settings.OUTBOX_DEAD_WINDOW_HOURS)
    pending = await session.scalar(
        select(func.count())
        .select_from(Outbox)
        .where(
            Outbox.topic.in_(EMAIL_TOPICS),
            Outbox.status == OutboxStatus.PENDING.value,
        )
    )
    stale = await session.scalar(
        select(func.count())
        .select_from(Outbox)
        .where(
            Outbox.topic.in_(EMAIL_TOPICS),
            Outbox.status == OutboxStatus.PENDING.value,
            is_stale(stale_after),
        )
    )
    dead = await session.scalar(
        select(func.count())
        .select_from(Outbox)
        .where(
            Outbox.topic.in_(EMAIL_TOPICS),
            Outbox.status == OutboxStatus.DEAD.value,
            Outbox.updated_at >= dead_since,
        )
    )
    given_up = await session.scalar(
        select(func.count())
        .select_from(NotificationDelivery)
        .where(
            mail_transitions.gave_up(NotificationDelivery),
            NotificationDelivery.attempts
            >= notification_settings.NOTIFICATIONS_MAX_ATTEMPTS,
            NotificationDelivery.updated_at >= dead_since,
        )
    )
    return EmailOutboxBacklog(
        pending=int(pending or 0),
        stale_pending=int(stale or 0),
        dead_last_window=int(dead or 0) + int(given_up or 0),
        dead_window_hours=worker_settings.OUTBOX_DEAD_WINDOW_HOURS,
        stale_after_minutes=worker_settings.OUTBOX_STALE_MINUTES,
    )


async def freshness_report(
    session: AsyncSession,
    *,
    now: datetime | None = None,
) -> FreshnessReport:
    moment = now or utc_now()
    successes = await operational_metrics.feed_successes()
    job_last = await operational_metrics.job_successes()
    telemetry_available = successes is not None
    seen = successes or {}
    jobs_seen = job_last or {}
    feeds: list[FeedFreshness] = []
    for rule in feed_rules():
        last = seen.get(rule.name)
        status = feed_status(
            rule,
            last_success=last,
            now=moment,
            telemetry_available=telemetry_available,
        )
        feeds.append(
            FeedFreshness(
                name=rule.name,
                status=status,
                enabled=rule.enabled(),
                last_success_at=last,
                max_age_minutes=int(rule.max_age.total_seconds() // 60),
            )
        )
    jobs: list[JobFreshness] = []
    for job in job_rules():
        job_seen = jobs_seen.get(job.name)
        jobs.append(
            JobFreshness(
                name=job.name,
                status=job_status(
                    job,
                    last_success=job_seen,
                    now=moment,
                    telemetry_available=telemetry_available,
                ),
                alerts=job.alerts,
                last_success_at=job_seen,
                max_age_minutes=int(job.max_age.total_seconds() // 60),
            )
        )
    backlog = await email_backlog(session, now=moment)
    feeds_ok = all(f.status in {FeedStatus.FRESH, FeedStatus.DISABLED} for f in feeds)
    # Only a job marked `alerts` can turn the report red, and only when it is STALE:
    # see job_status on why NEVER and UNKNOWN are not failures.
    jobs_ok = not any(job.alerts and job.status is FeedStatus.STALE for job in jobs)
    threshold = worker_settings.OUTBOX_ALERT_THRESHOLD
    email_ok = (
        backlog.stale_pending <= threshold and backlog.dead_last_window <= threshold
    )
    return FreshnessReport(
        healthy=feeds_ok and jobs_ok and email_ok,
        checked_at=moment,
        telemetry_available=telemetry_available,
        feeds=feeds,
        jobs=jobs,
        email_outbox=backlog,
    )


def failing_checks(report: FreshnessReport) -> list[str]:
    """Names of the checks behind a red verdict; empty when healthy."""
    names: list[str] = []
    if not report.telemetry_available:
        names.append("telemetry")
    for feed in report.feeds:
        if feed.status not in {FeedStatus.FRESH, FeedStatus.DISABLED}:
            names.append(f"feed:{feed.name}")
    for job in report.jobs:
        if job.alerts and job.status is FeedStatus.STALE:
            names.append(f"job:{job.name}")
    if report.email_outbox.stale_pending > worker_settings.OUTBOX_ALERT_THRESHOLD:
        names.append("email_outbox.stale_pending")
    if report.email_outbox.dead_last_window > worker_settings.OUTBOX_ALERT_THRESHOLD:
        names.append("email_outbox.dead_last_window")
    return names


def probe_report(report: FreshnessReport) -> ProbeReport:
    failing = failing_checks(report)
    return ProbeReport(
        healthy=report.healthy and not failing,
        checked_at=report.checked_at,
        failing_checks=failing,
    )


async def read_client_error_body(request: Request) -> bytes:
    """The raw body, refused as soon as it passes the cap (nothing is buffered past it)."""
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > CLIENT_ERROR_MAX_BYTES:
        raise ClientErrorTooLargeError()
    body = bytearray()
    async for chunk in request.stream():
        # Refuse before copying: a large chunk must never be appended to the buffer.
        if len(body) + len(chunk) > CLIENT_ERROR_MAX_BYTES:
            raise ClientErrorTooLargeError()
        body.extend(chunk)
    return bytes(body)


def parse_client_error(raw: bytes) -> ClientErrorReport:
    """The report, or a refusal that never says what was wrong with the input."""
    try:
        return ClientErrorReport.model_validate_json(raw)
    except ValidationError:
        raise ClientErrorRefusedError() from None


def check_client_error_age(report: ClientErrorReport, now: datetime) -> None:
    """Refuses a report stamped more than the clock skew into the future, or over a day old."""
    occurred = report.occurred_at
    if occurred.tzinfo is None:
        occurred = occurred.replace(tzinfo=UTC)
    if now.tzinfo is None:
        now = now.replace(tzinfo=UTC)
    if (
        occurred > now + CLIENT_ERROR_CLOCK_SKEW
        or now - occurred > CLIENT_ERROR_MAX_AGE
    ):
        raise ClientErrorRefusedError()


def _drop_request(event: Event, _hint: Hint) -> Event:
    """No request block (URL, headers, body) on a phone-app report, whatever the scope holds."""
    event.pop("request", None)
    return event


async def forward_client_error(report: ClientErrorReport, now: datetime) -> bool:
    """Sends the report to Sentry with the five allowed tags, or only logs that it arrived.

    Returns False when Sentry is configured but the report was kept back (hourly cap
    reached, or no shared counter), so the caller can tell the app to keep it and
    try again later. True otherwise, including when no error service is configured.

    Sentry is only used when it is configured, and only within the hourly cap
    (forward_budget). The count is validated but not forwarded: it is not an allowed
    tag (ADR-0037). The message text is fixed; the privacy scrubber masks it anyway.
    """
    if not sentry_sdk.is_initialized():
        logger.info("Phone app error report accepted; no error service is configured")
        return True
    if report.id is not None and await forward_budget.already_seen(report.id):
        logger.info("Phone app error report repeated; not forwarded again")
        return True
    if not await forward_budget.admit(now, report.app):
        await forward_budget.note_dropped(now)
        return False
    if report.id is not None:
        await forward_budget.mark_seen(report.id)
    with sentry_sdk.new_scope() as scope:
        scope.fingerprint = [
            "client-error",
            report.app,
            report.area,
            report.error_class,
            report.digest or "",
        ]
        scope.add_event_processor(_drop_request)
        scope.set_tag("app", report.app)
        scope.set_tag("area", report.area)
        scope.set_tag("error_class", report.error_class)
        if report.digest is not None:
            scope.set_tag("digest", report.digest)
        if report.release is not None:
            scope.set_tag("release", report.release)
        sentry_sdk.capture_message("Phone app error reported", level="error")
    return True
