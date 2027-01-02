"""arq worker entrypoint.

Run with:  uv run --frozen --package fast-back arq src.worker.main.WorkerSettings

Runs the platform's scheduled jobs and the jobs that domain manifests list
(``src/<domain>/register.py``, ADR-0031). The CAP publish outbox is drained by
``process_cap_jobs`` in ``src/cap/jobs.py``.
"""

from __future__ import annotations

import logging
from importlib import import_module
from socket import gethostname
from typing import Any

from arq import cron

from src import operational_metrics
from src.domains import installed, job_schedule, worker_jobs, worker_modules
from src.logging_config import configure_logging
from src.request_context import bind_job_context
from src.telemetry import sentry_options
from src.worker.closed_accounts import sweep_closed_accounts
from src.worker.config import worker_settings
from src.worker.cron_monitor import monitored
from src.worker.redis_settings import keep_connecting, worker_redis_settings

logger = logging.getLogger(__name__)

configure_logging(service="worker")


async def startup(ctx: dict[str, Any]) -> None:
    # arq always passes its connection; callers that only load modules do not.
    if "redis" in ctx:
        keep_connecting(ctx["redis"])
    # Imported here, not at module level: the health CLI loads this module and
    # must not pull in SQLAlchemy through db_timeouts.
    from src import db_timeouts

    # Name and bound this process's database connections as the worker's.
    db_timeouts.set_process_role("worker")
    # Fail before the worker starts if task dependencies cannot load. Health
    # probes only need Redis settings and must not repeat these imports.
    for module in (
        "src.database",
        *(("src.cap.service",) if installed("cap") else ()),
        "src.notifications.dispatch",
        "src.notifications.scheduler",
        "src.billing.reminders",
        "src.worker.retention",
        "src.auth.closures",
        "src.worker.outbox_health",
        "src.outbox",
        "src.auth.outbox_handlers",
        "src.notifications.outbox_handlers",
        "src.rewards.outbox_handlers",
        "src.content_distribution.outbox_handlers",
        *worker_modules(),
    ):
        import_module(module)
    # Integration event consumers (#2886): a broken manifest path stops here.
    from src import integration_events

    integration_events.install()
    from src.config import settings

    if settings.SENTRY_DSN and settings.ENVIRONMENT != "local":
        import sentry_sdk

        sentry_sdk.init(
            dsn=str(settings.SENTRY_DSN),
            environment=settings.ENVIRONMENT,
            **sentry_options(),
        )


@monitored(
    schedule="* * * * *", checkin_margin=2, max_runtime=5, min_interval_seconds=60
)
async def send_notification_emails(ctx: dict[str, Any]) -> int:
    from src.database import async_session_factory
    from src.notifications import dispatch as notification_dispatch

    async with async_session_factory() as session:
        try:
            result = await notification_dispatch.process_due_deliveries(session=session)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "send_notification_emails",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
        await operational_metrics.record_job(
            ctx.get("redis"),
            "send_notification_emails",
            str(ctx.get("job_id", "")),
            True,
        )
        return result


@monitored(
    schedule="* * * * *", checkin_margin=2, max_runtime=5, min_interval_seconds=60
)
async def send_outbound_emails(ctx: dict[str, Any]) -> int:
    from src.database import async_session_factory
    from src.notifications import dispatch as notification_dispatch

    async with async_session_factory() as session:
        try:
            result = await notification_dispatch.process_outbound_emails(
                session=session
            )
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "send_outbound_emails",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
        await operational_metrics.record_job(
            ctx.get("redis"), "send_outbound_emails", str(ctx.get("job_id", "")), True
        )
        return result


@monitored(
    schedule="* * * * *", checkin_margin=2, max_runtime=5, min_interval_seconds=60
)
async def drain_outbox(ctx: dict[str, Any]) -> int:
    """Run due platform outbox rows (email.send, ...); see ADR-0026."""
    from src import integration_events, outbox
    from src.database import async_session_factory

    # Importing these modules registers their outbox handlers (email.send,
    # rewards.qualifying_action, social.post.<platform>), and each domain
    # manifest's worker modules (webhook.deliver, bookings.deposit_paid,
    # events.notify, events.order_paid, events.order_refunded; ADR-0031).
    for module in (
        "src.auth.outbox_handlers",
        "src.notifications.outbox_handlers",
        "src.rewards.outbox_handlers",
        "src.content_distribution.outbox_handlers",
        *worker_modules(),
    ):
        import_module(module)
    integration_events.install()

    async with async_session_factory() as session:
        try:
            result = await outbox.drain(session)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"), "drain_outbox", str(ctx.get("job_id", "")), False
            )
            raise
    await operational_metrics.record_job(
        ctx.get("redis"), "drain_outbox", str(ctx.get("job_id", "")), True
    )
    return result


@monitored(schedule="40 4 * * *", checkin_margin=30, max_runtime=30)
async def reconcile_provider_refunds(ctx: dict[str, Any]) -> int:
    """Daily: compare captured Stripe payments' refunds with Stripe's full refund
    list and record any a truncated webhook list missed (#869). Stripe is test mode
    only (the adapter refuses any other key); with Stripe off the run does nothing.
    Returns the number of payments whose refunds changed."""
    from src.database import async_session_factory
    from src.payments import service as payments_service

    async with async_session_factory() as session:
        try:
            run = await payments_service.reconcile_recent_refunds(session)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "reconcile_provider_refunds",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
    logger.info(
        "refund reconciliation run",
        extra={
            "checked": run.checked,
            "changed": run.changed,
            "mismatched": run.mismatched,
            "failed": run.failed,
            "skipped_legacy": run.skipped_legacy,
            "partial": run.partial,
            "provider_off": run.provider_off,
        },
    )
    await operational_metrics.record_job(
        ctx.get("redis"),
        "reconcile_provider_refunds",
        str(ctx.get("job_id", "")),
        run.failed == 0,
    )
    return run.changed


@monitored(schedule="30 11 * * *", checkin_margin=30, max_runtime=60)
async def send_daily_newsletter(ctx: dict[str, Any]) -> int:
    """Daily climate newsletter at 07:30 Grenada time; queues nothing until switched on."""
    from src.database import async_session_factory
    from src.worker import newsletter_digest

    async with async_session_factory() as session:
        try:
            result = await newsletter_digest.run_daily(session)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "send_daily_newsletter",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
    await operational_metrics.record_job(
        ctx.get("redis"), "send_daily_newsletter", str(ctx.get("job_id", "")), True
    )
    return result


@monitored(schedule="* * * * *", checkin_margin=2, max_runtime=5)
async def release_social_posts(ctx: dict[str, Any]) -> int:
    """Queue social posts whose publish time has passed (ADR-0026 outbox; dry run)."""
    from src.content_distribution import service as content_service
    from src.database import async_session_factory

    async with async_session_factory() as session:
        try:
            result = await content_service.release_due(session)
            await session.commit()
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "release_social_posts",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
    await operational_metrics.record_job(
        ctx.get("redis"), "release_social_posts", str(ctx.get("job_id", "")), True
    )
    return result


@monitored(schedule="0 11 * * *", checkin_margin=30, max_runtime=30)
async def send_invoice_reminders(ctx: dict[str, Any]) -> int:
    """Queue payment reminders for open invoices (7 days before, due day, 7 days after)."""
    from src.billing import reminders
    from src.database import async_session_factory

    async with async_session_factory() as session:
        try:
            result = await reminders.send_due_reminders(session)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "send_invoice_reminders",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
        await operational_metrics.record_job(
            ctx.get("redis"), "send_invoice_reminders", str(ctx.get("job_id", "")), True
        )
        return result


@monitored(schedule="0 10 * * *", checkin_margin=30, max_runtime=30)
async def run_notification_sweeps(ctx: dict[str, Any]) -> int:
    from src.database import async_session_factory
    from src.notifications import scheduler

    async with async_session_factory() as session:
        try:
            result = await scheduler.run_sweeps(session)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "run_notification_sweeps",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
        await operational_metrics.record_job(
            ctx.get("redis"),
            "run_notification_sweeps",
            str(ctx.get("job_id", "")),
            True,
        )
        return result


@monitored(schedule="*/5 * * * *", checkin_margin=5, max_runtime=10)
async def run_gms_notification_sweeps(ctx: dict[str, Any]) -> int:
    """Time-based GMS notifications (overdue forecast, expiring warning, missing
    hour...). Each module lists its sweeps in its manifest (``notification_sweeps``)."""
    from src.database import async_session_factory
    from src.domains import notification_sweeps
    from src.notifications import gms_sweeps

    async with async_session_factory() as session:
        try:
            result = await gms_sweeps.run(session, notification_sweeps())
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "run_gms_notification_sweeps",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
        await operational_metrics.record_job(
            ctx.get("redis"),
            "run_gms_notification_sweeps",
            str(ctx.get("job_id", "")),
            True,
        )
        return result


@monitored(schedule="0,15,30,45 * * * *", checkin_margin=5, max_runtime=5)
async def check_alert_outbox(ctx: dict[str, Any]) -> int:
    """Fail loudly when due emails sit unsent, so job metrics show the alert path is stuck."""
    from datetime import timedelta

    from src.database import async_session_factory
    from src.notifications import service as notification_service

    async with async_session_factory() as session:
        stalled = await notification_service.count_stalled_deliveries(
            session, older_than=timedelta(minutes=10)
        )
    healthy = stalled == 0
    await operational_metrics.record_job(
        ctx.get("redis"), "check_alert_outbox", str(ctx.get("job_id", "")), healthy
    )
    if not healthy:
        raise RuntimeError(f"{stalled} notification emails stalled for over 10 minutes")
    return 0


@monitored(schedule="2,17,32,47 * * * *", checkin_margin=5, max_runtime=5)
async def check_outbox_backlog(ctx: dict[str, Any]) -> int:
    """Gauge dead and overdue rows in the platform outbox; warn above the threshold."""
    from datetime import timedelta

    from src.database import async_session_factory
    from src.worker import outbox_health

    stale_after = timedelta(minutes=worker_settings.OUTBOX_STALE_MINUTES)
    dead_window = timedelta(hours=worker_settings.OUTBOX_DEAD_WINDOW_HOURS)
    async with async_session_factory() as session:
        backlogs = [
            await outbox_health.platform_backlog(
                session, stale_after=stale_after, dead_window=dead_window
            )
        ]
    unhealthy = 0
    for backlog in backlogs:
        healthy = await outbox_health.report(
            ctx.get("redis"),
            backlog,
            threshold=worker_settings.OUTBOX_ALERT_THRESHOLD,
        )
        unhealthy += not healthy
    return unhealthy


@monitored(schedule="30 3 * * *", checkin_margin=30, max_runtime=60)
async def purge_expired_data(ctx: dict[str, Any]) -> int:
    """Daily retention purge (contact, data requests, pending subscriptions, comments)."""
    from src.database import async_session_factory
    from src.worker import retention

    async with async_session_factory() as session:
        try:
            result = await retention.purge_expired(session=session)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "purge_expired_data",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
    await operational_metrics.record_job(
        ctx.get("redis"), "purge_expired_data", str(ctx.get("job_id", "")), True
    )
    return result.total


_BACKFILL_CURSOR_KEY = "backfill_erased_contact_copies:mail_cursor"
_BACKFILL_CURSOR_TTL_SECONDS = 7 * 24 * 3600


async def backfill_erased_contact_copies(ctx: dict[str, Any]) -> dict[str, Any]:
    """One-off (enqueued by hand, not a cron): apply erasure's clearing rules to contacts
    erased before they existed (#2028). Idempotent; counts per table are the result.
    The mail pass stops at a deadline: enqueue the job again until ``mail_complete`` is
    true. Its resume point (organisation, mail row id) holds no address; it lives in Redis, not
    in the logs or the job result. See src/contacts/erasure_backfill.py."""
    import json

    from src.contacts import erasure_backfill
    from src.database import async_session_factory

    redis = ctx.get("redis")
    cursor: list[str] | None = None
    if redis is not None:
        saved = await redis.get(_BACKFILL_CURSOR_KEY)
        if saved:
            cursor = json.loads(saved)
    async with async_session_factory() as session:
        result = await erasure_backfill.backfill_erased_copies(
            session, mail_cursor=cursor
        )
    if redis is not None:
        if result.mail_complete or result.mail_cursor is None:
            await redis.delete(_BACKFILL_CURSOR_KEY)
        else:
            await redis.set(
                _BACKFILL_CURSOR_KEY,
                json.dumps(list(result.mail_cursor)),
                ex=_BACKFILL_CURSOR_TTL_SECONDS,
            )
    logger.info(
        "backfill_erased_contact_copies job_id=%s counts=%s",
        ctx.get("job_id", ""),
        result.as_dict(),
    )
    return result.as_dict()


@monitored(schedule="20 * * * *", checkin_margin=30, max_runtime=300)
async def sweep_booking_uploads(ctx: dict[str, Any]) -> int:
    """Hourly sweep of unreferenced booking uploads, 24 hours after upload (#1972).

    Removal in Studio is therefore permanent within 25 hours at most; the public
    route stops serving the file sooner (#2014). Batched and idempotent; see
    src/storage/sweep.py."""
    from src.database import async_session_factory
    from src.storage import sweep

    async with async_session_factory() as session:
        try:
            result = await sweep.sweep_unreferenced(session)
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "sweep_booking_uploads",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
    if result.objects_failed:
        # Rows are gone but these files are still in storage and still served.
        logger.warning(
            "Booking upload sweep left %s of %s file(s) in storage",
            result.objects_failed,
            result.swept,
            extra={"area": "storage"},
        )
    if result.swept and result.objects_failed == result.swept:
        # Every delete failed: an outage (credentials, reachability), not a bad object.
        await operational_metrics.record_job(
            ctx.get("redis"), "sweep_booking_uploads", str(ctx.get("job_id", "")), False
        )
        raise RuntimeError(
            "Booking upload sweep could not delete any file from storage"
        )
    await operational_metrics.record_job(
        ctx.get("redis"), "sweep_booking_uploads", str(ctx.get("job_id", "")), True
    )
    return result.swept


@monitored(schedule="25 4 * * *", checkin_margin=30, max_runtime=60)
async def purge_superuser_invitations(ctx: dict[str, Any]) -> int:
    """Delete superuser invitations that ended more than 90 days ago (ADR-0059).

    Accepted, revoked and expired rows go; their audit rows stay. Idempotent."""
    from src.auth import superuser_invitation
    from src.database import async_session_factory

    async with async_session_factory() as session:
        try:
            deleted = await superuser_invitation.purge_closed_invitations(session)
            await session.commit()
        except Exception:
            await operational_metrics.record_job(
                ctx.get("redis"),
                "purge_superuser_invitations",
                str(ctx.get("job_id", "")),
                False,
            )
            raise
    await operational_metrics.record_job(
        ctx.get("redis"),
        "purge_superuser_invitations",
        str(ctx.get("job_id", "")),
        True,
    )
    return deleted


@monitored(schedule="20 1,7,13,19 * * *", checkin_margin=30, max_runtime=15)
async def fetch_marine_environment(ctx: dict[str, Any]) -> int:
    """Fetch Copernicus Marine series. No-op unless credentials are set."""
    from src.database import async_session_factory
    from src.environmental import service as environmental_service
    from src.environmental.config import environmental_settings

    _ = ctx
    if not environmental_settings.marine_enabled:
        return 0
    async with async_session_factory() as session:
        stored = await environmental_service.refresh_marine(session)
    await operational_metrics.record_feed_success(ctx.get("redis"), "copernicus_marine")
    return stored


@monitored(schedule="30 10,22 * * *", checkin_margin=30, max_runtime=30)
async def fetch_air_environment(ctx: dict[str, Any]) -> int:
    """Fetch CAMS UV and dust series. No-op unless ADS credentials are set."""
    from src.database import async_session_factory
    from src.environmental import service as environmental_service
    from src.environmental.config import environmental_settings

    _ = ctx
    if not environmental_settings.air_enabled:
        return 0
    async with async_session_factory() as session:
        stored = await environmental_service.refresh_air(session)
    await operational_metrics.record_feed_success(ctx.get("redis"), "copernicus_cams")
    return stored


@monitored(schedule="15 6 * * *", checkin_margin=30, max_runtime=10)
async def fetch_climate_environment(ctx: dict[str, Any]) -> int:
    """Fetch NASA POWER daily rainfall and solar rows. No-op unless enabled."""
    from src.database import async_session_factory
    from src.environmental import service as environmental_service
    from src.environmental.config import environmental_settings

    if not environmental_settings.NASA_POWER_ENABLED:
        return 0
    async with async_session_factory() as session:
        stored = await environmental_service.refresh_climate(session)
    await operational_metrics.record_feed_success(ctx.get("redis"), "nasa_power")
    return stored


@monitored(schedule="10 * * * *", checkin_margin=15, max_runtime=5)
async def fetch_quakes_environment(ctx: dict[str, Any]) -> int:
    """Fetch USGS earthquakes near Grenada. No-op unless enabled."""
    from src.database import async_session_factory
    from src.environmental import service as environmental_service
    from src.environmental.config import environmental_settings

    if not environmental_settings.USGS_QUAKES_ENABLED:
        return 0
    async with async_session_factory() as session:
        stored = await environmental_service.refresh_earthquakes(session)
    await operational_metrics.record_feed_success(ctx.get("redis"), "usgs_quakes")
    return stored


@monitored(schedule="5,20,35,50 * * * *", checkin_margin=10, max_runtime=5)
async def fetch_space_weather_environment(ctx: dict[str, Any]) -> int:
    """Fetch the NOAA SWPC scales and alerts. No-op unless enabled."""
    from src.database import async_session_factory
    from src.environmental import service as environmental_service
    from src.environmental.config import environmental_settings

    if not environmental_settings.SWPC_ENABLED:
        return 0
    async with async_session_factory() as session:
        stored = await environmental_service.refresh_space_weather(session)
    await operational_metrics.record_feed_success(ctx.get("redis"), "noaa_swpc")
    return stored


@monitored(schedule="40 */3 * * *", checkin_margin=20, max_runtime=5)
async def fetch_eonet_environment(ctx: dict[str, Any]) -> int:
    """Fetch NASA EONET natural events near Grenada. No-op unless enabled."""
    from src.database import async_session_factory
    from src.environmental import service as environmental_service
    from src.environmental.config import environmental_settings

    if not environmental_settings.EONET_ENABLED:
        return 0
    async with async_session_factory() as session:
        stored = await environmental_service.refresh_natural_events(session)
    await operational_metrics.record_feed_success(ctx.get("redis"), "nasa_eonet")
    return stored


# Jobs that domain manifests contribute (ADR-0031 step 5), with their schedules.
_DOMAIN_JOBS = worker_jobs()
_DOMAIN_SCHEDULES = [
    (function, schedule)
    for function, job in _DOMAIN_JOBS
    if (schedule := job_schedule(job)) is not None
]


def __getattr__(name: str) -> Any:
    """Keep manifest jobs reachable as ``src.worker.main.<job>`` (tests, arq)."""
    for function, _ in globals().get("_DOMAIN_JOBS", ()):
        if function.__name__ == name:
            return function
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


class WorkerSettings:
    # Bound heartbeat staleness and prevent another worker masking this one.
    health_check_interval = 30
    health_check_key = f"grenmet:worker:{gethostname()}:health"
    redis_settings = worker_redis_settings()
    on_startup = startup
    on_job_start = bind_job_context
    functions = [
        send_notification_emails,
        send_outbound_emails,
        drain_outbox,
        reconcile_provider_refunds,
        run_notification_sweeps,
        run_gms_notification_sweeps,
        send_invoice_reminders,
        send_daily_newsletter,
        release_social_posts,
        purge_expired_data,
        sweep_booking_uploads,
        backfill_erased_contact_copies,
        purge_superuser_invitations,
        sweep_closed_accounts,
        check_alert_outbox,
        check_outbox_backlog,
        fetch_marine_environment,
        fetch_air_environment,
        fetch_climate_environment,
        fetch_quakes_environment,
        fetch_eonet_environment,
        fetch_space_weather_environment,
        # Jobs listed in domain manifests (ADR-0031).
        *(function for function, _ in _DOMAIN_JOBS),
    ]
    # A poll/ingest run must not hang a worker slot; retries of the cron function
    # itself are pointless because the durable outbox already tracks per-job
    # attempts and backoff, so keep arq-level tries at 1.
    job_timeout = 300
    max_tries = 1
    # On SIGTERM (a deploy) let running jobs finish for up to 45 s before
    # cancelling them. The worker's compose stop_grace_period is 60 s, which
    # leaves time to shut down (tests/test_runtime_limits.py checks the margin).
    job_completion_wait = 45
    cron_jobs = [
        # Drain the notification email outbox every 30 seconds.
        cron(send_notification_emails, second={0, 30}, run_at_startup=True),
        # Drain the public-flow email outbox (subscriptions, contact) too.
        cron(send_outbound_emails, second={15, 45}, run_at_startup=True),
        # Platform outbox (ADR-0026): emails and other side effects, offset so the
        # email worker (seconds 15 and 45) sends what this run queues.
        cron(drain_outbox, second={10, 40}, run_at_startup=False),
        # Stripe refunds beyond a webhook's ten-refund list (#869), daily 00:40 Grenada.
        cron(reconcile_provider_refunds, hour=4, minute=40, run_at_startup=False),
        # Daily reminders (expiries, overdue approvals) at 06:00 Grenada (UTC-4).
        cron(run_notification_sweeps, hour=10, minute=0, run_at_startup=False),
        # GMS time-based notifications every 5 minutes: forecast overdue (15 minutes
        # late), warning expiring, missing hourly observation (from 15 minutes past),
        # failed sends, queries and new NHC products. Idempotent per item.
        cron(
            run_gms_notification_sweeps,
            minute=set(range(0, 60, 5)),
            run_at_startup=False,
        ),
        # Invoice payment reminders at 07:00 Grenada (UTC-4); idempotent per stage.
        cron(send_invoice_reminders, hour=11, minute=0, run_at_startup=False),
        # Daily climate newsletter at 07:30 Grenada (UTC-4, no daylight saving);
        # no-op until NEWSLETTER_DIGEST_ENABLED is set. Idempotent per day.
        cron(send_daily_newsletter, hour=11, minute=30, run_at_startup=False),
        # Social posts due now go to the platform outbox every minute (second 0), so
        # drain_outbox (seconds 10 and 40) sends them. Dry run until live posting exists.
        cron(release_social_posts, run_at_startup=False),
        # Retention purge, 03:30 UTC (23:30 Grenada); idempotent and batched.
        cron(purge_expired_data, hour=3, minute=30, run_at_startup=False),
        # Unreferenced booking uploads, hourly at :20 (#1972); see src/storage/sweep.py.
        cron(sweep_booking_uploads, minute=20, run_at_startup=False),
        # Superuser invitations ended over 90 days ago, 04:25 UTC (00:25 Grenada).
        cron(purge_superuser_invitations, hour=4, minute=25, run_at_startup=False),
        # Closed accounts (#5140): the reminder, and the wipe on the final date, hourly.
        cron(sweep_closed_accounts, minute=52, run_at_startup=False),
        # Is the email outbox draining? Every 15 minutes.
        cron(check_alert_outbox, minute={0, 15, 30, 45}, run_at_startup=False),
        # Dead and overdue rows in the platform outbox, every 15 minutes.
        cron(check_outbox_backlog, minute={2, 17, 32, 47}, run_at_startup=False),
        # Copernicus Marine analysis/forecast, every 6 hours; no-op without credentials.
        cron(
            fetch_marine_environment,
            hour={1, 7, 13, 19},
            minute=20,
            run_at_startup=False,
            timeout=900,
        ),
        # CAMS runs (00/12 UTC) are published about 10 hours later. ADS requests
        # queue, so allow a long job timeout.
        cron(
            fetch_air_environment,
            hour={10, 22},
            minute=30,
            run_at_startup=False,
            timeout=1800,
        ),
        # NASA POWER daily rainfall and solar, 06:15 UTC (data lags a few days);
        # no-op unless NASA_POWER_ENABLED is set (#2425).
        cron(
            fetch_climate_environment,
            hour=6,
            minute=15,
            run_at_startup=False,
            timeout=600,
        ),
        # USGS earthquakes near Grenada, hourly at :10; no-op unless
        # USGS_QUAKES_ENABLED is set (#2430).
        cron(
            fetch_quakes_environment,
            minute=10,
            run_at_startup=False,
            timeout=300,
        ),
        # NASA EONET natural events near Grenada, every 3 hours at :40; no-op
        # unless EONET_ENABLED is set (#2430).
        cron(
            fetch_eonet_environment,
            hour={0, 3, 6, 9, 12, 15, 18, 21},
            minute=40,
            run_at_startup=False,
            timeout=300,
        ),
        # NOAA SWPC space weather every 15 minutes; no-op unless SWPC_ENABLED (#2430).
        cron(
            fetch_space_weather_environment,
            minute={5, 20, 35, 50},
            run_at_startup=False,
            timeout=120,
        ),
        # Schedules listed in domain manifests (ADR-0031).
        *(cron(function, **schedule) for function, schedule in _DOMAIN_SCHEDULES),
    ]


def _check_unique_job_names(functions: list[Any]) -> None:
    """arq keeps one job per name, so a manifest job may not reuse a name."""
    names = [function.__name__ for function in functions]
    duplicates = sorted({name for name in names if names.count(name) > 1})
    if duplicates:
        raise ValueError(f"worker job names used twice: {duplicates}")


_check_unique_job_names(WorkerSettings.functions)
