"""Hours from before a station's sending was last switched on (#3041).

While the switch is off another system reports the station, so WMO already has these
hours and a file from here would be a second report. They stay unsent after the switch
is back on: approval, corrections and Recover are refused. A person may still send one
by hand, by stating that the old system did not send it; who said so is audited.

Every hour before the switch-on counts, also one recorded before the switch went off:
its send may have failed or been cancelled, and the other system then took it over. Only
an hour that eRegister sent itself is its own to send again. The time comes from the
audit log, so nothing is typed in at the switch-over.
"""

import logging
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.audit.models import AuditEntry

from . import gate, stations
from .exceptions import BeforeSendingOnError
from .models import STATUS_QUEUED, STATUS_SENT, ERegisterSend

logger = logging.getLogger(__name__)

#: What the person confirms. The page shows the same words.
STATEMENT = "The old system did not send this hour"


async def switched_on_at(session: AsyncSession, station_id: str) -> datetime | None:
    """When sending last went from off to on; None for a station that never was off.

    An entry is written before the switch changes, so one may stand for a change that
    failed. ``old`` is what the switch really was: the newest entry from off to on is the
    real one, because the caller has seen that the switch is on now.
    """
    entries = await session.scalars(
        select(AuditEntry)
        .where(
            AuditEntry.entity_type == stations.AUDIT_ENTITY,
            AuditEntry.entity_id == station_id,
        )
        .order_by(AuditEntry.created_at.desc(), AuditEntry.id.desc())
    )
    changes = [
        (entry.created_at, change)
        for entry in entries
        for change in entry.changes
        if change.get("field") == "sends_enabled"
    ]
    if changes and changes[0][1].get("new") is False:
        # A switch-off that failed, or a change made outside the API.
        logger.warning(
            "eRegister sending is on, but the last audit entry switched it off",
            extra={"station_id": station_id},
        )
    for when, change in changes:
        if change.get("old") is False and change.get("new") is True:
            return when.replace(tzinfo=UTC)
    return None


async def _is_ours(
    session: AsyncSession,
    *,
    observation_id: UUID,
    station_id: str,
    observed_at: datetime,
    approved_at: datetime | None,
    target: str,
    switched_on: datetime,
) -> bool:
    """Whether eRegister sent this observation, or this approval follows such a send.

    A correction approved while sending was off is not: the other system reported it.
    """
    sent = set(
        await session.scalars(
            select(ERegisterSend.observation_id).where(
                ERegisterSend.station_id == station_id,
                ERegisterSend.target == target,
                ERegisterSend.observed_at
                == observed_at.astimezone(UTC).replace(tzinfo=None),
                ERegisterSend.status.in_((STATUS_QUEUED, STATUS_SENT)),
            )
        )
    )
    if observation_id in sent:
        return True
    return bool(sent) and approved_at is not None and approved_at >= switched_on


async def applies(
    session: AsyncSession,
    *,
    observation_id: UUID,
    station_id: str,
    observed_at: datetime,
    approved_at: datetime | None,
    target: str,
) -> bool:
    """Whether another system may have reported this hour."""
    switched_on = await switched_on_at(session, station_id)
    if switched_on is None or gate.valid_hour(observed_at) >= switched_on:
        return False
    return not await _is_ours(
        session,
        observation_id=observation_id,
        station_id=station_id,
        observed_at=observed_at,
        approved_at=approved_at,
        target=target,
        switched_on=switched_on,
    )


async def require_statement(
    session: AsyncSession,
    *,
    observation_id: UUID,
    station_id: str,
    observed_at: datetime,
    approved_at: datetime | None,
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
        observation_id=observation_id,
        station_id=station_id,
        observed_at=observed_at,
        approved_at=approved_at,
        target=target,
    ):
        return
    if not old_system_did_not_send:
        raise BeforeSendingOnError()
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
