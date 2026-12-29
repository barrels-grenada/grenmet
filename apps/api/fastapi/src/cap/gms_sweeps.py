"""GMS notification sweeps of the cap module (#2873).

They moved here from ``src/notifications/gms_sweeps.py``, which keeps the shared
helpers and the runner. ``run`` is listed in ``register.py``
(``notification_sweeps``) and runs every five minutes in the worker job
``run_gms_notification_sweeps``. Each sweep calls ``gms.tell`` with a
``dedupe_key`` built from the item, so a second run never notifies twice.
Notifications carry a summary and a link only.
"""

from datetime import UTC, datetime, timedelta

from sqlalchemy import Exists, String, cast, exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.delivery import mail_prefixes
from src.cap.models import (
    CapAlert,
    CapInfo,
    CapJobEvent,
    CapJobStatus,
    CapLifecycleState,
    CapMessageType,
    CapScope,
    CapStatus,
)
from src.notifications import gms, gms_sweeps, mail_counts
from src.notifications.models import Notification
from src.utils.timezones import GRENADA
from src.worker.config import worker_settings

WARNING_LEAD = timedelta(hours=1)
DELIVERY_LOOKBACK = timedelta(hours=24)
MAIL_WAIT = timedelta(minutes=30)
#: Duty hears of failing mail after this time, when nothing got through lately.
MAIL_GRACE = timedelta(minutes=15)
MAIL_QUIET = timedelta(minutes=5)
#: A mail that failed this often has been tried for about 15 minutes.
MAIL_TRIES = 5


async def warning_expiring(session: AsyncSession, now: datetime | None = None) -> int:
    """One hour before a published warning expires, if nothing replaced it."""
    from src.cap.notifications import headline

    moment = gms_sweeps.naive_utc(gms_sweeps.utc_moment(now))
    expiry = func.max(CapInfo.expires)
    rows = (
        await session.execute(
            select(CapAlert, expiry)
            .join(CapInfo, CapInfo.alert_id == CapAlert.id)
            .where(
                CapAlert.lifecycle_state == CapLifecycleState.PUBLISHED,
                CapAlert.status == CapStatus.ACTUAL,
                CapAlert.msg_type.in_((CapMessageType.ALERT, CapMessageType.UPDATE)),
            )
            .group_by(CapAlert.id)
            .having(expiry > moment, expiry <= moment + WARNING_LEAD)
            .order_by(expiry)
            .limit(gms_sweeps.MAX_ROWS)
        )
    ).all()
    if not rows:
        return 0
    recipients = await gms.duty_or_holders(
        session, gms.CAP_DUTY_PERMISSIONS, now=gms_sweeps.utc_moment(now)
    )
    told = 0
    for alert, expires in rows:
        told += await gms.tell(
            session,
            gms.WARNING_EXPIRING,
            recipients | {alert.created_by_user_id},
            {
                "headline": await headline(session, alert),
                "identifier": alert.identifier,
                "expires": expires.replace(tzinfo=UTC)
                .astimezone(GRENADA)
                .strftime("%H:%M"),
            },
            link_path=gms.alert_link(alert.identifier, alert.id, public=False),
            entity_type="cap_alert",
            entity_id=str(alert.id),
            dedupe_key=f"{gms.WARNING_EXPIRING}:{alert.id}",
        )
    return told


async def delivery_failed(session: AsyncSession, now: datetime | None = None) -> int:
    """Warning deliveries (CAP publish jobs) that used every attempt.

    Moved from the eRegister ``send_failed`` sweep: same notification kind,
    recipients and dedupe key (``send_failed:cap_job:<id>``), so a job told
    before the move is not told again.
    """
    from src.cap.publish import dispatch

    jobs = await dispatch.exhausted_jobs(
        session=session,
        max_attempts=worker_settings.CAP_JOB_MAX_ATTEMPTS,
        window=DELIVERY_LOOKBACK,
    )
    if not jobs:
        return 0
    recipients = await gms.duty_or_holders(
        session, gms.SENDER_PERMISSIONS, now=gms_sweeps.utc_moment(now)
    )
    told = 0
    for job in jobs[: gms_sweeps.MAX_ROWS]:
        told += await gms.tell(
            session,
            gms.SEND_FAILED,
            recipients,
            {
                "what": "warning delivery",
                "detail": f"The {job.kind} delivery of a warning failed after {job.attempts} attempts.",
            },
            link_path="/cap/integrations",
            entity_type="cap_job",
            entity_id=str(job.id),
            dedupe_key=f"{gms.SEND_FAILED}:cap_job:{job.id}",
        )
    return told


async def email_failed(session: AsyncSession, now: datetime | None = None) -> int:
    """Tell the duty team when emails of a warning failed for good after the job succeeded.

    At most three times for each job: when mail keeps failing while the tries go on, with the numbers so far when others still wait after ``MAIL_WAIT``, and
    with the final numbers when none waits. So a first small number is not the last word.

    Mail keeps failing when one mail failed ``MAIL_TRIES`` times, or when a try failed and
    nothing of the job got through for ``MAIL_QUIET``. In an outage each run stops after a
    few failures, so with many subscribers no single mail is tried often.
    """
    moment = gms_sweeps.utc_moment(now)
    end = gms_sweeps.naive_utc(moment)
    prefix = f"{gms.SEND_FAILED}:cap_mail:"
    so_far = ":so_far"
    trying = ":trying"

    # The usual dedupe key is per person. Look at what an earlier shift was told
    # too, and keep each warning's link in its own notice.
    def reported(suffix: str) -> Exists:
        return exists().where(
            Notification.event_key == gms.SEND_FAILED,
            Notification.group_key == prefix + cast(CapJobEvent.id, String) + suffix,
        )

    jobs = await session.execute(
        select(
            CapJobEvent.id,
            CapJobEvent.created_at,
            CapAlert.id,
            CapAlert.identifier,
            reported(so_far),
            reported(trying),
        )
        .join(CapAlert, CapAlert.id == CapJobEvent.alert_id)
        .where(
            CapJobEvent.kind == "publish.email",
            CapJobEvent.status == CapJobStatus.SUCCEEDED,
            CapJobEvent.updated_at.between(end - DELIVERY_LOOKBACK, end),
            CapAlert.status == CapStatus.ACTUAL,
            CapAlert.scope == CapScope.PUBLIC,
            ~reported(""),
        )
        .order_by(CapJobEvent.created_at.desc())
        .limit(gms_sweeps.MAX_ROWS)
    )
    recipients = None
    told = 0
    for job_id, queued_at, alert_id, identifier, told_so_far, told_trying in jobs:
        prefixes = mail_prefixes(alert_id, identifier)
        counts = await mail_counts.count_mail(session, *prefixes)
        numbers = counts.failed and not (
            counts.waiting and (told_so_far or queued_at + MAIL_WAIT > end)
        )
        quiet = counts.last_sent_at is None or counts.last_sent_at <= end - MAIL_QUIET
        if not numbers and (
            told_trying
            or told_so_far
            or not counts.waiting
            or queued_at + MAIL_GRACE > end
            or not await mail_counts.any_failing(
                session, *prefixes, tries=0 if quiet else MAIL_TRIES
            )
        ):
            continue
        if recipients is None:
            recipients = await gms.duty_or_holders(
                session, gms.SENDER_PERMISSIONS, now=moment
            )
        total = counts.total
        key = f"{prefix}{job_id}"
        if not numbers:
            key += trying
            detail = (
                f"Emails of a warning keep failing. After more than 15 minutes "
                f"{counts.waiting} of {total} are still waiting. The system keeps trying "
                "for up to about 12 hours, as long as the warning is in force."
            )
        elif counts.waiting:
            key += so_far
            detail = (
                f"{counts.failed} of {total} emails of a warning could not be delivered "
                f"so far. Still waiting: {counts.waiting}."
            )
        elif counts.failed == total:
            detail = f"None of the {total} emails of a warning could be delivered."
        else:
            detail = f"{counts.failed} of {total} emails of a warning could not be delivered."
        told += await gms.tell(
            session,
            gms.SEND_FAILED,
            recipients,
            {"what": "warning email", "detail": detail, "can_retry": False},
            link_path=gms.alert_link(identifier, alert_id, public=False),
            entity_type="cap_job",
            entity_id=str(job_id),
            dedupe_key=key,
            group_key=key,
        )
    return told


async def run(session: AsyncSession, now: datetime | None = None) -> int:
    """Warning expiring and failed warning deliveries (main database only)."""
    return await gms_sweeps.run_steps(
        session,
        {
            "warning_expiring": lambda: warning_expiring(session, now),
            "delivery_failed": lambda: delivery_failed(session, now),
            "email_failed": lambda: email_failed(session, now),
        },
    )
