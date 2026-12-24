"""Which leave requests and parking permits ever belonged to a person, for their audit rows.

A leave draft that was deleted, or a permit moved to somebody else, is not among
today's rows; its audit trail has the phone or address as well. One rule finds them
all: the ids of today's records of the person, plus the ids of every record whose audit
trail names the person as ``user_id`` at any time. What the other holders of such a
record wrote is theirs: ``redact_while_held`` leaves it alone."""

import uuid
from collections.abc import Callable, Sequence
from typing import Any

from sqlalchemy import JSON, column, exists, func, literal, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.usernames import REDACTED
from src.hr.leave.models import LeaveRequest
from src.hr.parking.models import ParkingPermit

#: One audit row: its id and its changes.
Row = tuple[uuid.UUID, list[dict[str, Any]]]

_MODELS: dict[str, Any] = {
    "leave_request": LeaveRequest,
    "parking_permit": ParkingPermit,
}


async def record_ids(
    session: AsyncSession, entity_type: str, user_ids: Sequence[uuid.UUID]
) -> list[str]:
    """Ids (as audit ``entity_id`` text) of every ``entity_type`` record of these people."""
    model = _MODELS[entity_type]
    today = {
        str(i)
        for i in await session.scalars(
            select(model.id).where(model.user_id.in_(list(user_ids)))
        )
    }
    change = func.json_array_elements(AuditEntry.changes).table_valued(
        column("value", JSON)
    )
    value = change.c.value
    names = [str(u) for u in user_ids]
    named = exists(
        select(literal(1))
        .select_from(change)
        .where(
            value["field"].as_string() == "user_id",
            or_(
                value["old"].as_string().in_(names),
                value["new"].as_string().in_(names),
            ),
        )
    )
    ever = await session.scalars(
        select(AuditEntry.entity_id).where(
            AuditEntry.entity_type == entity_type,
            AuditEntry.record_type == entity_type,
            named,
        )
    )
    return sorted(today | set(ever))


def redact_while_held(
    rows: Sequence[Row],
    *,
    person: uuid.UUID,
    holder: uuid.UUID | None,
    goes: Callable[[str, Any], bool],
) -> list[Row]:
    """The rows of ONE record that change when the person's values in them are cleared.

    ``rows`` run from the oldest to the newest. A value belongs to whoever held the record
    when it was written. So the row that hands the record over loses one side only, and in
    a later change the ``old`` value can still be the former holder's. ``holder`` is who
    holds the record today; it counts only when no row names a holder. ``goes`` says for a
    field and a value whether it is one of those the deletion clears."""
    me = str(person)
    named = [c for _, changes in rows for c in changes if c.get("field") == "user_id"]
    holds = named[0].get("old") if named else (str(holder) if holder else None)
    writers: dict[str, str | None] = {}
    changed: list[Row] = []
    for entry_id, changes in rows:
        held = holds
        for change in changes:
            if change.get("field") == "user_id":
                holds = change.get("new")
        redacted = []
        for change in changes:
            field = str(change.get("field"))
            sides = {
                "old": writers.get(field, held),
                "new": holds,
            }
            writers[field] = holds
            redacted.append(
                change
                | {
                    side: REDACTED
                    for side, writer in sides.items()
                    if writer == me
                    and change.get(side) is not None
                    and goes(field, change[side])
                }
            )
        if redacted != list(changes):
            changed.append((entry_id, redacted))
    return changed
