"""Dispatch queued CAP job events (durable outbox) to their publish handlers.

This is the testable core of the worker — no Redis/arq required. ``src/worker/main.py``
is the thin arq entrypoint that calls ``process_due_jobs`` on a schedule.
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta
from typing import Any

import httpx
from sqlalchemy import or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.cap.models import (
    CapAlert,
    CapJobEvent,
    CapJobStatus,
    CapMessageType,
    CapScope,
    CapStatus,
)
from src.cap.publish import (
    email_channel,
    in_force,
    last_known_good,
    publishers,
    push_channel,
    wis2_channel,
)
from src.cap.publish.publishers import (
    PublishDeferred,
    PublishError,
    _prior_delivered,
    _prior_next_hook,
    _prior_tried,
)
from src.cap.tasks import MESSAGE_KINDS, PICTURE_KINDS
from src.utils.datetime import utc_now
from src.utils.retry_state import RetryTable, backoff_seconds

logger = logging.getLogger(__name__)

Handler = Callable[..., Awaitable[dict[str, Any]]]

# Exponential backoff for FAILED-job retries: base * 2**(attempts-1), capped.
#: Client-level timeout for the shared job client (httpx's implicit default was 5 s).
JOB_CLIENT_TIMEOUT = httpx.Timeout(connect=5.0, read=5.0, write=5.0, pool=5.0)
_RETRY_BASE_SECONDS = 10
# A job that waits for another one looks again after this long.
_DEFERRED_SECONDS = 60
_RETRY_MAX_SECONDS = 3600
DEFAULT_MAX_ATTEMPTS = 5

# A job is queued, claimed (running), then succeeded, skipped or failed. A failed job
# is claimed again when due. Skipped covers both a handler that chose not to act and
# a retired channel, which is moved from queued or failed by SQL (not checked here).
STATUS_MOVES: RetryTable[CapJobStatus] = RetryTable(
    {
        CapJobStatus.QUEUED: frozenset({CapJobStatus.RUNNING, CapJobStatus.SKIPPED}),
        CapJobStatus.RUNNING: frozenset(
            {
                CapJobStatus.RUNNING,
                CapJobStatus.SUCCEEDED,
                CapJobStatus.SKIPPED,
                CapJobStatus.FAILED,
            }
        ),
        CapJobStatus.FAILED: frozenset({CapJobStatus.RUNNING, CapJobStatus.SKIPPED}),
        CapJobStatus.SUCCEEDED: frozenset(),
        CapJobStatus.SKIPPED: frozenset(),
    }
)


def _retry_delay_seconds(attempts: int) -> int:
    """Backoff for a job that has failed ``attempts`` times (attempts >= 1)."""
    return backoff_seconds(
        attempts, base_seconds=_RETRY_BASE_SECONDS, max_seconds=_RETRY_MAX_SECONDS
    )


def _set_status(job: CapJobEvent, status: CapJobStatus) -> None:
    STATUS_MOVES.require(job.status, status)
    job.status = status


def _keep_delivered(*results: object) -> dict[str, Any]:
    """Who was served, and which browsers had a turn, on earlier attempts: kept when a
    job is failed."""
    kept = {
        "delivered": sorted(set[str]().union(*map(_prior_delivered, results))),
        "tried": sorted(set[str]().union(*map(_prior_tried, results))),
    }
    return {key: ids for key, ids in kept.items() if ids}


#: A webhook or browser job whose batch ran out of time, after reaching new recipients,
#: is resumed without spending an attempt. This ceiling bounds those resumed runs
#: (#2207): about six slow hooks fit in one run, so 40 runs cover well over 200 hooks.
PROGRESS_ROUNDS_MAX = 40

#: The jobs that send one recipient after another and save where they stopped.
_ONE_BY_ONE_KINDS = frozenset({"publish.webhooks", "publish.push"})


def _progress_rounds(result: object) -> int:
    """How many runs of this job moved on to new hooks without using an attempt."""
    if not isinstance(result, dict):
        return 0
    rounds = result.get("progress_rounds", 0)
    return rounds if isinstance(rounds, int) else 0


def _had_a_turn(result: object) -> set[str]:
    return _prior_delivered(result) | _prior_tried(result)


def _moved_on(job: CapJobEvent, previous_result: object) -> bool:
    """True when this run stopped at a recipient it had not stopped at before.

    ``job.result`` is the failure record of this run, so its ``next_hook`` is where
    this run stopped; a run that stopped where the last one did made no progress.
    Browsers get no free second round: their run counts only when it reached one that
    had no turn in this job yet.
    """
    if job.kind not in _ONE_BY_ONE_KINDS:
        return False
    stopped_at = _prior_next_hook(job.result)
    if stopped_at is None or stopped_at == _prior_next_hook(previous_result):
        return False
    return job.kind != "publish.push" or bool(
        _had_a_turn(job.result) - _had_a_turn(previous_result)
    )


#: Kinds that are never skipped for a finished alert: the last-known-good copy
#: rebuilds the whole active set, so it must run after a cancel or expiry too.
ALWAYS_RUN_KINDS = frozenset({"publish.last_known_good"})

#: The kinds that send the message itself to people or subscribers.
SENDING_KINDS = _ONE_BY_ONE_KINDS | {"publish.email"}


async def _no_longer_in_force(
    *, session: AsyncSession, job: CapJobEvent, alert: CapAlert
) -> str | None:
    """Why this job must not send any more, or None while it should run (#4250).

    Picture jobs always run: they send nothing and draw the warning's state, so a
    late one says CANCELLED, REPLACED or ENDED. The rule for the rest is
    ``in_force.reason_not_to_send``. For an Update it holds only for what people and
    subscribers receive: its PDF is still made, and the WMO hand-off has an order of
    its own.
    """
    if job.kind in ALWAYS_RUN_KINDS or job.kind in PICTURE_KINDS:
        return None
    if alert.msg_type == CapMessageType.UPDATE and job.kind not in SENDING_KINDS:
        return None
    return await in_force.reason_not_to_send(session=session, alert_id=alert.id)


def _skip_result(reason: str, previous: object) -> dict[str, Any]:
    """Skip record that keeps who already received it and the report markers."""
    result: dict[str, Any] = {
        "skipped": True,
        "reason": reason,
        **_keep_delivered(previous),
    }
    next_hook = _prior_next_hook(previous)
    if next_hook is not None:
        result["next_hook"] = next_hook
    if isinstance(previous, dict) and FAILURE_REPORTED_KEY in previous:
        result[FAILURE_REPORTED_KEY] = previous[FAILURE_REPORTED_KEY]
    return result


KIND_HANDLERS: dict[str, Handler] = {
    "publish.webhooks": publishers.publish_webhooks,
    "publish.pdf": publishers.publish_pdf,
    "publish.static_map": publishers.publish_static_map,
    "publish.social_image": publishers.publish_social_image,
    "publish.last_known_good": last_known_good.publish_last_known_good,
    "publish.email": email_channel.publish_email,
    "publish.push": push_channel.publish_push,
    "publish.wis2box": wis2_channel.publish_wis2box_job,
}


async def dispatch_job(
    *,
    session: AsyncSession,
    job: CapJobEvent,
    http_client: httpx.AsyncClient,
    deadline: float | None = None,
    max_attempts: int = DEFAULT_MAX_ATTEMPTS,
) -> CapJobEvent:
    """Run a single job's handler and persist its outcome (status/attempts/result)."""
    # Commit RUNNING before anything is sent, so another worker tick no longer
    # sees the job as due (and the row lock taken at selection is released).
    previous_result = job.result
    _set_status(job, CapJobStatus.RUNNING)
    job.attempts += 1
    job.updated_at = utc_now()
    session.add(job)
    await session.commit()

    handler = KIND_HANDLERS.get(job.kind)
    try:
        if handler is None:
            raise PublishError({"error": f"no handler for kind '{job.kind}'"})
        alert = await session.get(CapAlert, job.alert_id) if job.alert_id else None
        if job.alert_id is not None and alert is None:
            raise PublishError({"error": "publish job alert not found"})
        if alert is not None and (
            alert.status != CapStatus.ACTUAL or alert.scope != CapScope.PUBLIC
        ):
            result = {"skipped": True, "reason": "CAP message is not Public Actual"}
        elif alert is not None and (
            stale := await _no_longer_in_force(session=session, job=job, alert=alert)
        ):
            result = _skip_result(stale, previous_result)
            logger.info(
                "CAP job skipped", extra={"job_id": str(job.id), "reason": stale}
            )
        else:
            # These send one by one and need the batch's deadline.
            extra = {"deadline": deadline} if job.kind in _ONE_BY_ONE_KINDS else {}
            result = await handler(
                session=session, job=job, http_client=http_client, **extra
            )
        _set_status(
            job,
            CapJobStatus.SKIPPED if result.get("skipped") else CapJobStatus.SUCCEEDED,
        )
        job.result = result
        job.next_retry_at = None
    except in_force.SendingStopped as exc:
        _set_status(job, CapJobStatus.SKIPPED)
        previous = previous_result if isinstance(previous_result, dict) else {}
        job.result = _skip_result(exc.reason, {**previous, "delivered": exc.delivered})
        job.next_retry_at = None
        logger.info(
            "CAP job stopped", extra={"job_id": str(job.id), "reason": exc.reason}
        )
    except PublishError as exc:
        _set_status(job, CapJobStatus.FAILED)
        job.result = {**exc.details, "error_class": "PublishError"}
        rounds = _progress_rounds(previous_result)
        if exc.details.get("permanent") is True:
            # Only an error that says so is never retried: the attempts are used up
            # and the exhausted-job check reports it. Every other error retries.
            job.attempts = max(job.attempts, max_attempts)
            job.next_retry_at = None
        elif isinstance(exc, PublishDeferred):
            # It waits for another job, which ends or counts as dead after
            # _STALE_RUNNING: the attempts are for sending (#913).
            job.attempts -= 1
            job.next_retry_at = utc_now() + timedelta(seconds=_DEFERRED_SECONDS)
        elif _moved_on(job, previous_result) and rounds < (PROGRESS_ROUNDS_MAX):
            # The batch ran out of time after reaching new ones: this run made progress,
            # so it does not use up one of the job's attempts (#2207).
            rounds += 1
            job.attempts -= 1
            job.next_retry_at = utc_now()
        else:
            job.next_retry_at = utc_now() + timedelta(
                seconds=_retry_delay_seconds(job.attempts)
            )
        if rounds:
            job.result = {**job.result, "progress_rounds": rounds}
        logger.warning(
            "CAP job failed", extra={"job_id": str(job.id), "kind": job.kind}
        )
    except Exception as exc:
        # A failed statement leaves the transaction unusable: roll back, then reload the
        # job as committed (including the hooks the run saved before it failed).
        await session.rollback()
        await session.refresh(job)
        in_run = job.result
        _set_status(job, CapJobStatus.FAILED)
        # Keep who already received it so the retry does not send to them again.
        job.result = {
            "error": str(exc),
            "error_class": type(exc).__name__,
            **_keep_delivered(previous_result, in_run),
        }
        # Where the run had got to, so the retry does not restart at the first hook.
        next_hook = _prior_next_hook(in_run)
        if next_hook is not None:
            job.result = {**job.result, "next_hook": next_hook}
        rounds = _progress_rounds(in_run)
        if rounds:
            job.result = {**job.result, "progress_rounds": rounds}
        job.next_retry_at = utc_now() + timedelta(
            seconds=_retry_delay_seconds(job.attempts)
        )
        logger.exception("CAP job errored", extra={"job_id": str(job.id)})

    if (
        job.status == CapJobStatus.SKIPPED
        and job.kind in SENDING_KINDS
        and job.alert_id
    ):
        # Not sent because a later message is out? That one has to be on its way.
        await in_force.queue_the_later_ones(
            session=session, alert_id=job.alert_id, kind=job.kind
        )
    job.updated_at = utc_now()
    session.add(job)
    await session.commit()
    return job


# A RUNNING job whose worker died is picked up again after this long.
_STALE_RUNNING = timedelta(minutes=15)


def _due_clause(*, now: Any, max_attempts: int) -> Any:
    return or_(
        CapJobEvent.status == CapJobStatus.QUEUED,
        (CapJobEvent.status == CapJobStatus.FAILED)
        & (CapJobEvent.attempts < max_attempts)
        # Only retry once the backoff window has elapsed.
        & (CapJobEvent.next_retry_at.is_(None) | (CapJobEvent.next_retry_at <= now)),
        # A crashed worker leaves RUNNING behind; retry it once it is clearly stale.
        (CapJobEvent.status == CapJobStatus.RUNNING)
        & (CapJobEvent.attempts < max_attempts)
        & (CapJobEvent.updated_at <= now - _STALE_RUNNING),
    )


def _no_picture_drawing(*, now: Any) -> Any:
    """True while no picture job is RUNNING and fresh, so a picture may be claimed.

    One picture is drawn at a time: a storage outage then holds one place, not one
    per run (#4738). A RUNNING job whose worker died is stale after ``_STALE_RUNNING``
    and no longer counts. A failed picture is FAILED, not RUNNING, so its backoff
    frees the place.
    """
    drawing = aliased(CapJobEvent)
    return ~(
        select(drawing.id)
        .where(
            drawing.kind.in_(PICTURE_KINDS),
            drawing.status == CapJobStatus.RUNNING,
            drawing.updated_at > now - _STALE_RUNNING,
        )
        .exists()
    )


async def fail_abandoned_jobs(*, session: AsyncSession, max_attempts: int) -> int:
    """Mark RUNNING jobs whose worker died on the last attempt as FAILED.

    A job stuck RUNNING with every attempt used is neither due (it has no attempt
    left) nor reported (``exhausted_jobs`` only looks at FAILED rows), so delivery
    would stop without anyone being told. Failing it keeps who already received it
    and lets the exhausted-job check report it.
    """
    now = utc_now()
    rows = await session.scalars(
        select(CapJobEvent)
        .where(
            CapJobEvent.status == CapJobStatus.RUNNING,
            CapJobEvent.attempts >= max_attempts,
            CapJobEvent.updated_at <= now - _STALE_RUNNING,
        )
        .with_for_update(skip_locked=True)
        .execution_options(populate_existing=True)
    )
    jobs = list(rows.all())
    for job in jobs:
        _set_status(job, CapJobStatus.FAILED)
        job.next_retry_at = None
        job.updated_at = now
        job.result = {
            "error": "worker stopped during the final attempt",
            "error_class": "WorkerStopped",
            **_keep_delivered(job.result),
        }
        session.add(job)
    if jobs:
        await session.commit()
        logger.warning(
            "CAP jobs abandoned on the final attempt", extra={"count": len(jobs)}
        )
    return len(jobs)


# MQTT has no publisher (owner decision 2026-10-30). Jobs queued
# for them before that decision are retired here, not left to fail as exhausted.
RETIRED_CHANNEL_KINDS = ("publish.mqtt",)
RETIRED_CHANNEL_REASON = "channel not configured: MQTT is not planned"


async def retire_unconfigured_channel_jobs(*, session: AsyncSession) -> int:
    """Mark queued or failed jobs of retired channels SKIPPED, with the reason. Idempotent."""
    result = await session.execute(
        update(CapJobEvent)
        .where(
            CapJobEvent.kind.in_(RETIRED_CHANNEL_KINDS),
            CapJobEvent.status.in_((CapJobStatus.QUEUED, CapJobStatus.FAILED)),
        )
        .values(
            status=CapJobStatus.SKIPPED,
            next_retry_at=None,
            result={"skipped": True, "reason": RETIRED_CHANNEL_REASON},
            updated_at=utc_now(),
        )
        .execution_options(synchronize_session=False)
    )
    await session.commit()
    # The update statement reports how many rows it touched; typed as a generic Result.
    rowcount = getattr(result, "rowcount", 0) or 0
    return int(rowcount)


async def process_due_jobs(
    *,
    session: AsyncSession,
    limit: int = 20,
    max_attempts: int = DEFAULT_MAX_ATTEMPTS,
    http_client: httpx.AsyncClient | None = None,
) -> int:
    """Process QUEUED jobs (and FAILED jobs under the retry limit). Returns count handled.

    Jobs are claimed one at a time with ``FOR UPDATE SKIP LOCKED``; ``dispatch_job``
    commits RUNNING before sending, so two overlapping runs never take the same job.
    """
    owns_client = http_client is None
    client = http_client or httpx.AsyncClient(timeout=JOB_CLIENT_TIMEOUT)
    handled = 0
    # The worker cancels the whole batch at its job timeout: stop starting jobs early
    # enough that the last one can finish.
    deadline = publishers.batch_deadline()
    try:
        await retire_unconfigured_channel_jobs(session=session)
        await fail_abandoned_jobs(session=session, max_attempts=max_attempts)
        while handled < limit and publishers.batch_open(deadline):
            result = await session.execute(
                select(CapJobEvent)
                .where(
                    _due_clause(now=(now := utc_now()), max_attempts=max_attempts),
                    # Pictures wait while one is being drawn; messages never do.
                    or_(
                        CapJobEvent.kind.not_in(PICTURE_KINDS),
                        _no_picture_drawing(now=now),
                    ),
                )
                # Across all due warnings, claim messages before storage,
                # then pictures, with the maps last.
                .order_by(
                    CapJobEvent.kind.not_in(MESSAGE_KINDS),
                    CapJobEvent.kind.in_(PICTURE_KINDS),
                    CapJobEvent.kind == "publish.static_map",
                    CapJobEvent.created_at,
                )
                .limit(1)
                .with_for_update(skip_locked=True)
                .execution_options(populate_existing=True)
            )
            job = result.scalars().first()
            if job is None:
                break
            await dispatch_job(
                session=session,
                job=job,
                http_client=client,
                deadline=deadline,
                max_attempts=max_attempts,
            )
            handled += 1
        if handled:
            logger.info("Processed CAP jobs", extra={"count": handled})
        return handled
    finally:
        if owns_client:
            await client.aclose()


async def exhausted_jobs(
    *, session: AsyncSession, max_attempts: int, window: timedelta
) -> list[CapJobEvent]:
    """FAILED jobs that used every attempt: nobody will retry these."""
    rows = await session.scalars(
        select(CapJobEvent)
        .where(
            CapJobEvent.status == CapJobStatus.FAILED,
            CapJobEvent.attempts >= max_attempts,
            CapJobEvent.updated_at >= utc_now() - window,
        )
        .order_by(CapJobEvent.created_at)
    )
    return list(rows.all())


# Key in ``job.result`` that records when an exhausted job was reported. The marker
# goes when the job is retried (``dispatch_job`` replaces the result) or retired
# (``retire_unconfigured_channel_jobs`` sets it SKIPPED with a new result).
FAILURE_REPORTED_KEY = "failure_reported_at"


def failure_reported(job: CapJobEvent) -> bool:
    """True once the exhausted-job check has reported this job."""
    return isinstance(job.result, dict) and FAILURE_REPORTED_KEY in job.result


def mark_failure_reported(job: CapJobEvent, *, at: datetime) -> None:
    """Record the report on the job. Leaves ``updated_at`` alone so the 7-day window holds."""
    job.result = {**(job.result or {}), FAILURE_REPORTED_KEY: at.isoformat()}
