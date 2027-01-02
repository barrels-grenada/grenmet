"""GMS notification sweeps of the eregister module (#2873).

They moved here from ``src/notifications/gms_sweeps.py``, which keeps the shared
helpers and the runner. ``run`` is listed in ``register.py``
(``notification_sweeps``) and runs every five minutes in the worker job
``run_gms_notification_sweeps``. Each sweep calls ``gms.tell`` with a
``dedupe_key`` built from the item, so a second run never notifies twice.
Notifications carry a summary and a link only.
"""

from datetime import UTC, datetime, timedelta
from typing import Final

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.eregister import deliveries, sends, stations
from src.eregister.gate import SOURCE_MANUAL, official_source, valid_hour
from src.eregister.models import (
    STATUS_QUEUED,
    STATUS_SENT,
    TARGET_EMAIL,
    TARGET_WIS2,
    ERegisterSend,
)
from src.feature_flags import service as flag_service
from src.notifications import gms, gms_sweeps
from src.utils.datetime import utc_now
from src.worker import cron_monitor

OBSERVATION_GRACE = timedelta(minutes=15)
LOOKBACK = timedelta(hours=24)
#: How long an observation email is tried before duty staff hear of it.
EMAIL_GRACE = timedelta(minutes=15)
QUERY_LOOKBACK = timedelta(hours=48)
#: How long after an acceptance its sends may still be on their way to the queue.
HAND_OFF_GRACE = timedelta(minutes=10)
_TARGET_NAMES: Final = {
    TARGET_WIS2: "WIS2 publication",
    TARGET_EMAIL: "observation email",
}

#: The hourly "Observation missing" alert stays off until GMS records 78958 in
#: eRegister (owner, 8 Dec 2026, #3027): observers still use another system, so
#: an empty hour is expected and the alert would fire every hour. An unknown flag
#: is off; on the move-over day the owner creates it enabled for everyone.
OBSERVATION_ALERTS_FLAG: Final = "eregister-observation-alerts"


async def observation_missing(
    session: AsyncSession, register: AsyncSession, now: datetime | None = None
) -> int:
    """Fifteen minutes after the hour, tell the observer on duty nothing was recorded."""
    if not await flag_service.is_enabled(session, OBSERVATION_ALERTS_FLAG):
        return 0
    moment = gms_sweeps.utc_moment(now)
    hour = (moment - OBSERVATION_GRACE).replace(minute=0, second=0, microsecond=0)
    stations = (
        (
            await register.execute(
                text(
                    "SELECT station_id, schedule, manual_hours_utc"
                    " FROM observations.stations WHERE active ORDER BY 1"
                )
            )
        )
        .mappings()
        .all()
    )
    missing: list[str] = []
    for row in stations:
        station = row["station_id"]
        # Only hours a person must record; automatic hours arrive by themselves.
        if (
            official_source(row["schedule"], list(row["manual_hours_utc"]), hour)
            != SOURCE_MANUAL
        ):
            continue
        recorded = await register.scalar(
            text(
                "SELECT 1 FROM register_observations WHERE station_id = :station"
                " AND kind = 'SYNOP' AND observed_at >= :hour"
                " AND observed_at < :next AND state::text NOT IN ('rejected', 'superseded')"
                " LIMIT 1"
            ),
            {"station": station, "hour": hour, "next": hour + timedelta(hours=1)},
        )
        if not recorded:
            missing.append(station)
    if not missing:
        return 0
    # The observer on duty; with no roster, or nobody on shift, all register
    # staff who may record observations.
    observers = await gms.duty_or_holders(session, gms.OBSERVER_PERMISSIONS, now=moment)
    told = 0
    for station in missing:
        told += await gms.tell(
            session,
            gms.OBSERVATION_MISSING,
            observers,
            {"station": station, "hour": gms_sweeps.hour_text(hour)},
            link_path="/wxproducts/hourly",
            entity_type="register_hour",
            entity_id=f"{station}:{hour.isoformat()}",
            dedupe_key=f"{gms.OBSERVATION_MISSING}:{station}:{hour.isoformat()}",
        )
    return told


async def register_review_requested(
    session: AsyncSession, register: AsyncSession, now: datetime | None = None
) -> int:
    """Accepted records nobody has reviewed yet: register staff other than the observer."""
    moment = gms_sweeps.utc_moment(now)
    rows = (
        (
            await register.execute(
                text(
                    "SELECT id, station_id, observed_at, actor_id FROM register_observations"
                    " WHERE state::text = 'accepted' AND reviewed_at IS NULL"
                    " AND kind = 'SYNOP' AND observed_at >= :since"
                    " ORDER BY observed_at LIMIT :limit"
                ),
                {"since": moment - LOOKBACK, "limit": gms_sweeps.MAX_ROWS},
            )
        )
        .mappings()
        .all()
    )
    if not rows:
        return 0
    reviewers = await gms.permission_holders(session, gms.REGISTER_REVIEW_PERMISSIONS)
    told = 0
    for row in rows:
        observer = gms_sweeps.user_id_or_none(row["actor_id"])
        told += await gms.tell(
            session,
            gms.REVIEW_REQUESTED,
            reviewers,
            {
                "subject": f"observation {row['station_id']}",
                "detail": f"The {gms_sweeps.hour_text(row['observed_at'])} observation awaits an optional review.",
            },
            link_path="/wxproducts/hourly",
            entity_type="register_observation",
            entity_id=str(row["id"]),
            dedupe_key=f"{gms.REVIEW_REQUESTED}:register:{row['id']}",
            exclude=(observer,) if observer else (),
            group_key="register",
        )
    return told


async def record_query(
    session: AsyncSession, register: AsyncSession, now: datetime | None = None
) -> int:
    """A reviewer asked the observer a question; tell the observer once per query."""
    moment = gms_sweeps.utc_moment(now)
    rows = (
        (
            await register.execute(
                text(
                    "SELECT id, station_id, observed_at, actor_id, reviewed_at"
                    " FROM register_observations"
                    " WHERE review_outcome = 'query' AND reviewed_at >= :since"
                    " ORDER BY reviewed_at LIMIT :limit"
                ),
                {"since": moment - QUERY_LOOKBACK, "limit": gms_sweeps.MAX_ROWS},
            )
        )
        .mappings()
        .all()
    )
    told = 0
    for row in rows:
        observer = gms_sweeps.user_id_or_none(row["actor_id"])
        if observer is None:
            continue
        told += await gms.tell(
            session,
            gms.RECORD_QUERY,
            (observer,),
            {
                "station": row["station_id"],
                "hour": gms_sweeps.hour_text(row["observed_at"]),
            },
            link_path="/wxproducts/hourly",
            entity_type="register_observation",
            entity_id=str(row["id"]),
            # A new query after a replaced review is a new notification.
            dedupe_key=f"{gms.RECORD_QUERY}:{row['id']}:{row['reviewed_at'].isoformat()}",
        )
    return told


def _hour(send: ERegisterSend) -> str:
    return gms_sweeps.hour_text(send.observed_at.replace(tzinfo=UTC))


async def observation_email_waiting(session: AsyncSession) -> int:
    """Bring the state of queued observation emails up to date, and tell duty staff of
    one that is not sent after ``EMAIL_GRACE``, while the tries go on.

    One that ended as failed is told by ``send_failed``, which runs next. A row whose
    history somebody is reading at this moment waits for the next run."""
    now = utc_now()
    waiting = (
        await session.scalars(
            select(ERegisterSend)
            .where(
                ERegisterSend.target == TARGET_EMAIL,
                ERegisterSend.status == STATUS_QUEUED,
                ERegisterSend.created_at >= now - LOOKBACK,
            )
            .order_by(ERegisterSend.created_at)
            .limit(gms_sweeps.MAX_ROWS)
            .with_for_update(skip_locked=True)
            .execution_options(populate_existing=True)
        )
    ).all()
    late = [
        send
        for send in waiting
        if not await sends.settle_email(session, send)
        and send.created_at <= now - EMAIL_GRACE
        and await sends.is_trying(session, send)
    ]
    if not late:
        return 0
    recipients = await gms.duty_or_holders(session, gms.SENDER_PERMISSIONS)
    told = 0
    for send in late:
        until = sends.useful_until(send)
        key = f"{gms.SEND_FAILED}:eregister_send:{send.id}:waiting"
        told += await gms.tell(
            session,
            gms.SEND_FAILED,
            recipients,
            {
                "what": "observation email, still trying",
                "detail": (
                    f"The observation email for station {send.station_id} ({_hour(send)}) "
                    f"has not reached every address yet. The system keeps trying until {until:%H:%M} UTC, "
                    "and you will hear again if it is not sent by then."
                ),
                "can_retry": False,
            },
            link_path="/wxproducts/hourly",
            entity_type="eregister_send",
            entity_id=str(send.id),
            dedupe_key=key,
            # A notice of its own, so that the last one is not folded into it.
            group_key=key,
        )
    return told


def _email_not_sent(send: ERegisterSend) -> str:
    """What a person has to know to decide about a report nobody received in time."""
    detail = send.detail or {}
    if detail.get("partial_delivery"):
        return (
            f"{send.last_error} for station {send.station_id} ({_hour(send)}). "
            "The system has stopped trying. To send the late report, open that hour "
            "in the register and choose Email observation. It then goes to every "
            "address again."
        )
    if send.last_error == sends.EXPIRED_RECORD:
        return (
            f"It is not known whether the observation email for station {send.station_id} "
            f"({_hour(send)}) was sent: its delivery record was removed before anybody "
            "checked it. Ask the recipients before you send it again."
        )
    missing, total = detail.get("not_sent"), send.recipients
    some = f" to {missing} of {total} addresses" if missing and missing != total else ""
    # A hand-off that never became a mail has a reason of our own, safe to show.
    why = f" Reason: {send.last_error}." if detail.get("refused") else ""
    return (
        f"The observation email for station {send.station_id} ({_hour(send)}) was NOT "
        f"sent{some}, and the system has stopped trying.{why} A late report still has "
        "value for the climate record, so please decide whether to send it. To send it, "
        "open that hour in the register and choose Email observation."
        + (" It then goes to every address again." if some else "")
    )


async def send_failed(session: AsyncSession, now: datetime | None = None) -> int:
    """WIS2 publications and observation emails that gave up.

    A hand-off refused by design (the hour belongs to the automatic source,
    another station's record, a replaced observation) is stored as ``failed``
    with ``detail.policy`` so the send history shows it; it is not a fault, so
    duty is not told (#2789). A missing WIS2 or email configuration is still a
    failure duty hears about, except on staging, where neither is configured by
    design (#2788).

    Failed warning deliveries are the cap module's sweep (``delivery_failed``).
    """
    moment = gms_sweeps.utc_moment(now)
    since = gms_sweeps.naive_utc(moment - LOOKBACK)
    failed = (
        await session.scalars(
            select(ERegisterSend)
            .where(
                ERegisterSend.status == "failed",
                ERegisterSend.updated_at >= since,
                ERegisterSend.refused_by_policy.is_(False),
            )
            .order_by(ERegisterSend.updated_at)
            .limit(gms_sweeps.MAX_ROWS)
        )
    ).all()
    if not failed:
        return 0
    recipients = await gms.duty_or_holders(session, gms.SENDER_PERMISSIONS, now=moment)
    told = 0
    for send in failed:
        email = send.target == TARGET_EMAIL
        what = "observation email" if email else "WIS2 publication"
        key = f"{gms.SEND_FAILED}:eregister_send:{send.id}"
        told += await gms.tell(
            session,
            gms.SEND_FAILED,
            recipients,
            {
                "what": what,
                "detail": _email_not_sent(send)
                if email
                else f"The {what} for station {send.station_id} ({_hour(send)}) failed after {send.attempts} attempts.",
                "can_retry": not email,
            },
            link_path="/wxproducts/hourly",
            entity_type="eregister_send",
            entity_id=str(send.id),
            dedupe_key=key,
            group_key=key if email else None,
        )
    return told


async def _was_due(
    session: AsyncSession,
    register: AsyncSession,
    station_id: str,
    observed_at: datetime,
    accepted_at: datetime,
) -> bool:
    """Whether the acceptance should have queued its sends, and still may.

    Record only now is never reported, so a later pause delays the notice until
    sending resumes, if that is within the look-back. Otherwise the switch and the
    first hour as they were at the acceptance decide, so a later switch-on or a
    moved first hour changes nothing.
    """
    if await stations.record_only(register, station_id, observed_at):
        return False
    enabled, send_from, first_hour_moved = await deliveries.switch_at(
        session, station_id=station_id, moment=accepted_at
    )
    if enabled is False:
        return False
    return not (
        first_hour_moved
        and send_from is not None
        and valid_hour(observed_at) < send_from
    )


async def hand_off_missing(
    session: AsyncSession, register: AsyncSession, now: datetime | None = None
) -> int:
    """Tell duty staff of an accepted hour whose sends were never queued.

    The acceptance commits in the register and the sends are queued in the
    application database afterwards. A stop between the two leaves no send row,
    so ``send_failed`` has nothing to find. This only tells; a person sends.

    A queued or sent row counts for any approval of the observation, because the
    hand-off refuses to repeat it; any other row counts only for the approval it
    was made after. An unsent email stopped by a rejection never counts. One run newly reports at most ``MAX_ROWS`` hours,
    newest first; hours already told do not count.
    """
    moment = gms_sweeps.utc_moment(now)
    accepted = (
        (
            await register.execute(
                text(
                    "SELECT id, station_id, observed_at, qc_at"
                    " FROM register_observations"
                    " WHERE state::text = 'accepted' AND kind = 'SYNOP'"
                    " AND qc_at >= :since AND qc_at <= :until ORDER BY qc_at DESC"
                ),
                {"since": moment - LOOKBACK, "until": moment - HAND_OFF_GRACE},
            )
        )
        .mappings()
        .all()
    )
    if not accepted:
        return 0
    approved = {row["id"]: gms_sweeps.naive_utc(row["qc_at"]) for row in accepted}
    sends_made = await session.execute(
        select(
            ERegisterSend.observation_id,
            ERegisterSend.target,
            ERegisterSend.status,
            ERegisterSend.updated_at,
            ERegisterSend.detail["rejected"].as_boolean(),
        ).where(ERegisterSend.observation_id.in_(list(approved)))
    )
    queued = {
        (observation_id, target)
        for observation_id, target, status, updated_at, rejected in sends_made
        # An unsent email of a rejected entry says nothing about a later approval.
        if status == STATUS_SENT
        or (
            not rejected
            and (status == STATUS_QUEUED or updated_at >= approved[observation_id])
        )
    }
    reported = told = 0
    recipients = None
    for row in accepted:
        if reported >= gms_sweeps.MAX_ROWS:
            break
        station = row["station_id"]
        missing = [
            name
            for target, name in _TARGET_NAMES.items()
            if (row["id"], target) not in queued
        ]
        if not missing or not await _was_due(
            session, register, station, row["observed_at"], row["qc_at"]
        ):
            continue
        if recipients is None:
            recipients = await gms.duty_or_holders(
                session, gms.SENDER_PERMISSIONS, now=moment
            )
        # The approval is part of the key: a reopened hour that is lost again is
        # told again, and not folded into the earlier notice.
        key = f"{gms.SEND_FAILED}:register_hand_off:{row['id']}:{row['qc_at'].isoformat()}"
        new = await gms.tell(
            session,
            gms.SEND_FAILED,
            recipients,
            {
                "what": "observation not queued",
                "detail": (
                    f"The observation for station {station} "
                    f"({gms_sweeps.hour_text(row['observed_at'])}) was accepted, but "
                    f"nothing was queued for its {' and '.join(missing)}. Open that "
                    "hour in the register and send it by hand, or read there why it "
                    "cannot be sent."
                ),
                "can_retry": False,
            },
            link_path="/wxproducts/hourly",
            entity_type="register_observation",
            entity_id=str(row["id"]),
            dedupe_key=key,
            group_key=key,
        )
        # Only a notice that was new counts: an hour told on an earlier run must
        # not keep an older, untold one waiting until it is past the look-back.
        reported += bool(new)
        told += new
    return told


async def _return_lost_emails(session: AsyncSession, register: AsyncSession) -> int:
    await sends.return_lost_emails(session, register)
    return 0


async def run(session: AsyncSession, now: datetime | None = None) -> int:
    """Failed sends always, first, so a broken eRegister database setting cannot
    hold back the WIS2 and observation email alerts; then missing observations, review
    requests and queries when the eRegister database is configured."""
    from src.eregister import database as register_database

    total = await gms_sweeps.run_steps(
        session,
        {
            "observation_email_waiting": lambda: observation_email_waiting(session),
            "send_failed": lambda: send_failed(session, now),
        },
    )
    register = register_database.create_session()
    if register is None:
        await cron_monitor.missing_database(
            "run_gms_notification_sweeps", "EREGISTER_DATABASE_URL"
        )
        return total
    async with register:
        total += await gms_sweeps.run_steps(
            session,
            {
                "observation_missing": lambda: observation_missing(
                    session, register, now
                ),
                "register_review_requested": lambda: register_review_requested(
                    session, register, now
                ),
                "record_query": lambda: record_query(session, register, now),
                "hand_off_missing": lambda: hand_off_missing(session, register, now),
                # Last: it locks station rows until the register session ends.
                "return_lost_emails": lambda: _return_lost_emails(session, register),
            },
            sources=(register,),
        )
    return total
