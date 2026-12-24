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

from src.eregister.gate import SOURCE_MANUAL, official_source
from src.eregister.models import ERegisterSend
from src.feature_flags import service as flag_service
from src.notifications import gms, gms_sweeps
from src.worker import cron_monitor

OBSERVATION_GRACE = timedelta(minutes=15)
LOOKBACK = timedelta(hours=24)
QUERY_LOOKBACK = timedelta(hours=48)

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
    sends = (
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
    if not sends:
        return 0
    recipients = await gms.duty_or_holders(session, gms.SENDER_PERMISSIONS, now=moment)
    told = 0
    for send in sends:
        what = "WIS2 publication" if send.target == "wis2" else "observation email"
        told += await gms.tell(
            session,
            gms.SEND_FAILED,
            recipients,
            {
                "what": what,
                "detail": f"The {what} for station {send.station_id} ({gms_sweeps.hour_text(send.observed_at.replace(tzinfo=UTC))}) failed after {send.attempts} attempts.",
            },
            link_path="/wxproducts/hourly",
            entity_type="eregister_send",
            entity_id=str(send.id),
            dedupe_key=f"{gms.SEND_FAILED}:eregister_send:{send.id}",
        )
    return told


async def run(session: AsyncSession, now: datetime | None = None) -> int:
    """Failed sends always, first, so a broken eRegister database setting cannot
    hold back the WIS2 and observation email alerts; then missing observations, review
    requests and queries when the eRegister database is configured."""
    from src.eregister import database as register_database

    total = await gms_sweeps.run_steps(
        session, {"send_failed": lambda: send_failed(session, now)}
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
            },
            sources=(register,),
        )
    return total
