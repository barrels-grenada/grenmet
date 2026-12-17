"""Check and recover one missing hour of a station (#1309, second slice).

The source of an hour is the eRegister itself: the register SYNOP the observer keyed,
and the WIS2 send log. "Check" looks for a live register SYNOP of the station-hour and
for a WIS2 file already queued or sent. "Recover" hands an accepted SYNOP to the normal
WIS2 path (``sends.queue_wis2``: same gate, BUFR check and one-file-per-hour rule), so a
recovered hour is indistinguishable from one sent on time. Nothing is invented: an hour
with no record is reported ``nothing_found``.

One check per station at a time: a Postgres advisory lock taken without waiting
(``pg_try_advisory_xact_lock``) is held until the send row commits, across workers. A
second request while it is held is refused (409, "busy"), never queued behind it.
Duplicates are prevented twice: the check reports ``already_sent`` when a WIS2 file of
the hour is queued or sent, and ``sends._claim`` refuses a second queue per observation.
Every outcome is audited (entity ``eregister_missing_hour``).
"""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Final, Literal
from uuid import UUID

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth.models import User
from src.exceptions import AppException

from . import sends
from .missing_hours import LIVE_STATES
from .models import STATUS_QUEUED, STATUS_SENT, TARGET_WIS2, ERegisterSend

AUDIT_ENTITY: Final = "eregister_missing_hour"
BUSY_MESSAGE: Final = "A check for this station is already running. Try again shortly."

#: Hours older than this are not recovered here: a late WIS2 file that old is no
#: longer a live observation, and the window bounds what one click can queue.
MAX_AGE: Final = timedelta(days=7)

RecoverOutcome = Literal[
    "queued", "already_sent", "not_accepted", "nothing_found", "too_old"
]


@dataclass(frozen=True)
class RecoverResult:
    outcome: RecoverOutcome
    message: str
    observation_id: UUID | None = None
    observation_state: str | None = None
    send_id: UUID | None = None


async def take_station_lock(session: AsyncSession, station_id: str) -> None:
    """Hold the station's check until the transaction ends, or refuse at once."""
    got = await session.scalar(
        select(
            func.pg_try_advisory_xact_lock(
                func.hashtextextended(f"eregister-recover:{station_id}", 0)
            )
        )
    )
    if not got:
        raise AppException(BUSY_MESSAGE, 409)


async def _wis2_send_status(
    session: AsyncSession, station_id: str, hour: datetime
) -> str | None:
    """``sent`` or ``queued`` when a WIS2 file of the station-hour already exists."""
    statuses = set(
        await session.scalars(
            select(ERegisterSend.status).where(
                ERegisterSend.station_id == station_id,
                ERegisterSend.target == TARGET_WIS2,
                ERegisterSend.observed_at == hour.astimezone(UTC).replace(tzinfo=None),
                ERegisterSend.status.in_((STATUS_QUEUED, STATUS_SENT)),
            )
        )
    )
    for wanted in (STATUS_SENT, STATUS_QUEUED):
        if wanted in statuses:
            return wanted
    return None


async def _live_rows(
    register: AsyncSession, station_id: str, hour: datetime
) -> list[tuple[UUID, str]]:
    """``(id, state)`` of live register SYNOP of the hour, accepted first, newest first."""
    result = await register.execute(
        text(
            "SELECT id, state::text AS state FROM register_observations"
            " WHERE station_id = :station AND kind = 'SYNOP'"
            " AND state::text = ANY(:states) AND observed_at = :hour"
            " ORDER BY (state::text = 'accepted') DESC, created_at DESC"
        ),
        {"station": station_id, "states": list(LIVE_STATES), "hour": hour},
    )
    return [(UUID(str(row.id)), row.state) for row in result.all()]


async def check_and_recover(
    *,
    session: AsyncSession,
    register: AsyncSession,
    user: User,
    station_id: str,
    hour: datetime,
) -> RecoverResult:
    """Check the hour and queue it for WIS2 when a sendable record exists.

    Every attempt is audited, refused ones too (outcome ``busy`` or ``refused``, in a
    commit of their own after the failed work was rolled back), then re-raised.
    """
    # Read before any rollback: a rollback expires the loaded user.
    actor_id = user.id
    try:
        await take_station_lock(session, station_id)
        result = await _decide(
            session=session,
            register=register,
            user=user,
            station_id=station_id,
            hour=hour,
        )
    except AppException as error:
        await session.rollback()
        outcome = "busy" if error.message == BUSY_MESSAGE else "refused"
        await _audit(
            session,
            actor_id=actor_id,
            station_id=station_id,
            hour=hour,
            outcome=outcome,
            detail=error.message,
        )
        raise
    await _audit(
        session,
        actor_id=actor_id,
        station_id=station_id,
        hour=hour,
        outcome=result.outcome,
        observation_id=result.observation_id,
        send_id=result.send_id,
    )
    return result


async def _decide(
    *,
    session: AsyncSession,
    register: AsyncSession,
    user: User,
    station_id: str,
    hour: datetime,
) -> RecoverResult:
    if hour < datetime.now(UTC) - MAX_AGE:
        return RecoverResult(
            "too_old",
            f"Hours older than {MAX_AGE.days} days are not recovered here.",
        )
    existing = await _wis2_send_status(session, station_id, hour)
    if existing is not None:
        return RecoverResult(
            "already_sent",
            "A WIS2 file of this hour is already "
            + ("sent." if existing == STATUS_SENT else "queued."),
        )
    rows = await _live_rows(register, station_id, hour)
    if not rows:
        return RecoverResult(
            "nothing_found", "The register has no SYNOP for this hour."
        )
    observation_id, state = rows[0]
    if state != "accepted":
        why = (
            "Historical records are never sent."
            if state == "historical"
            else "Accept it in the register first."
        )
        return RecoverResult(
            "not_accepted",
            f"A {state} SYNOP exists for this hour but is not accepted. {why}",
            observation_id=observation_id,
            observation_state=state,
        )
    item = await sends.load_sendable(register, observation_id, require_accepted=True)
    send = await sends.queue_wis2(
        session=session,
        register=register,
        item=item,
        observation_id=observation_id,
        user=user,
        resend=False,
    )
    return RecoverResult(
        "queued",
        "The accepted SYNOP was queued for WIS2.",
        observation_id=observation_id,
        observation_state=state,
        send_id=send.id,
    )


async def _audit(
    session: AsyncSession,
    *,
    actor_id: UUID,
    station_id: str,
    hour: datetime,
    outcome: str,
    observation_id: UUID | None = None,
    send_id: UUID | None = None,
    detail: str | None = None,
) -> None:
    key = f"{station_id}:{hour.astimezone(UTC):%Y-%m-%dT%H:00Z}"
    audit_service.set_actor(session, actor_id)
    await audit_service.record_change(
        session,
        entity_type=AUDIT_ENTITY,
        entity_id=key,
        record_type=AUDIT_ENTITY,
        record_id=key,
        action="recover",
        changes={
            "outcome": (None, outcome),
            "observation_id": (None, str(observation_id) if observation_id else None),
            "send_id": (None, str(send_id) if send_id else None),
            "detail": (None, detail),
        },
    )
    await session.commit()
