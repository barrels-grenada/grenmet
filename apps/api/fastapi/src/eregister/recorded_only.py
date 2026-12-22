"""Hours recorded while a station's sending was switched off (#3041).

While the switch is off another system reports the station, so WMO already has these
hours and a file from here would be a second report. They stay unsent after the switch
is back on: approval, corrections and Recover are refused. A person may still send one
by hand, by stating that the old system did not send it; who said so is audited.

An hour counts when its observation time, or the approval of the observation or of one
it corrects, falls in an off period. Both are read from the audit log, which is written
before the switch changes, so nothing is typed in at the switch-over and an hour keyed
late from paper counts too.
"""

from collections.abc import Iterable
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.audit.models import AuditEntry

from . import deliveries, gate
from .exceptions import RecordedWhileOffError
from .models import STATUS_QUEUED, STATUS_SENT, ERegisterSend

#: What the person confirms. The page shows the same words.
STATEMENT = "The old system did not send this hour"


def _in_any(moment: datetime, periods: Iterable[deliveries.OffPeriod]) -> bool:
    return any(off <= moment and (on is None or moment < on) for off, on in periods)


async def _approved_at(
    session: AsyncSession, observation_ids: list[UUID]
) -> list[datetime]:
    rows = await session.scalars(
        select(AuditEntry.created_at).where(
            AuditEntry.entity_type == "eregister_observation",
            AuditEntry.entity_id.in_([str(item) for item in observation_ids]),
            AuditEntry.action == "accept",
        )
    )
    return [moment.replace(tzinfo=UTC) for moment in rows]


async def _sent_from_here(
    session: AsyncSession, *, station_id: str, observed_at: datetime, target: str
) -> bool:
    """eRegister itself sent this hour, so its corrections belong here too."""
    found = await session.scalar(
        select(func.count())
        .select_from(ERegisterSend)
        .where(
            ERegisterSend.station_id == station_id,
            ERegisterSend.target == target,
            ERegisterSend.observed_at
            == observed_at.astimezone(UTC).replace(tzinfo=None),
            ERegisterSend.status.in_((STATUS_QUEUED, STATUS_SENT)),
        )
    )
    return bool(found)


async def applies(
    session: AsyncSession,
    register: AsyncSession,
    *,
    observation_id: UUID,
    station_id: str,
    observed_at: datetime,
    target: str,
) -> bool:
    """Whether the hour was recorded while sending was off and never sent from here."""
    # The switch is on now, so a period without an end is an "off" that never took
    # effect (its audit entry is written first).
    periods = [
        period
        for period in await deliveries.off_periods(
            session, station_id=station_id, until=datetime.now(UTC)
        )
        if period[1] is not None
    ]
    if not periods:
        return False
    if not _in_any(gate.valid_hour(observed_at), periods):
        chain = [observation_id, *await gate.ancestors(register, observation_id)]
        approvals = await _approved_at(session, chain)
        if not any(_in_any(moment, periods) for moment in approvals):
            return False
    return not await _sent_from_here(
        session, station_id=station_id, observed_at=observed_at, target=target
    )


async def require_statement(
    session: AsyncSession,
    register: AsyncSession,
    *,
    observation_id: UUID,
    station_id: str,
    observed_at: datetime,
    target: str,
    actor_id: UUID,
    old_system_did_not_send: bool,
) -> None:
    """Refuse such an hour, or stage the audit entry of the person's statement.

    The entry commits with the send row, so there is never one without the other. The
    caller has checked that the switch is on.
    """
    if not await applies(
        session,
        register,
        observation_id=observation_id,
        station_id=station_id,
        observed_at=observed_at,
        target=target,
    ):
        return
    if not old_system_did_not_send:
        raise RecordedWhileOffError()
    audit_service.set_actor(session, actor_id)
    audit_service.stage_entry(
        session,
        entity_type="eregister_send_confirmed",
        entity_id=str(observation_id),
        record_type="eregister_send_confirmed",
        record_id=str(observation_id),
        organisation_id=None,
        action="confirm",
        changes=[
            {"field": "station_id", "old": None, "new": station_id},
            {"field": "hour", "old": None, "new": f"{observed_at:%Y-%m-%dT%H:%MZ}"},
            {"field": "target", "old": None, "new": target},
            {"field": "statement", "old": None, "new": STATEMENT},
        ],
    )
