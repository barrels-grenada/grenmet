"""Which leave requests and parking permits ever belonged to a person, for their audit rows.

A leave draft that was deleted, or a permit moved to somebody else, is not among
today's rows; its audit trail has the phone or address as well. One rule finds them
all: the ids of today's records of the person, plus the ids of every record whose audit
trail names the person as ``user_id`` at any time. What the other holders of such a
record wrote is theirs: ``redact_while_held`` leaves it alone."""

import uuid
from collections import defaultdict
from collections.abc import Callable, Sequence
from typing import Any

from sqlalchemy import (
    JSON,
    ColumnElement,
    CompoundSelect,
    String,
    and_,
    cast,
    column,
    exists,
    func,
    literal,
    or_,
    select,
    union,
)
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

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


def _some_change(
    entry: Any, holds: Callable[[Any], ColumnElement[bool]]
) -> ColumnElement[bool]:
    """SQL: ``holds`` is true for one of the changes of this audit row."""
    change = func.json_array_elements(entry.changes).table_valued(column("value", JSON))
    return exists(select(literal(1)).select_from(change).where(holds(change.c.value)))


def accounts_with_a_value(entity_type: str, field: str) -> CompoundSelect[tuple[str]]:
    """SQL: the ids, as text, of the accounts that ever held a record of this type whose
    trail has a value of ``field``: one that is neither empty nor ``[redacted]``. The same
    records as ``record_ids``."""
    model = _MODELS[entity_type]
    row, owner = aliased(AuditEntry), aliased(AuditEntry)
    with_a_value = select(row.entity_id).where(
        row.entity_type == entity_type,
        row.record_type == entity_type,
        _some_change(
            row,
            lambda value: and_(
                value["field"].as_string() == field,
                or_(
                    value["old"].as_string() != REDACTED,
                    value["new"].as_string() != REDACTED,
                ),
            ),
        ),
    )
    change = func.json_array_elements(owner.changes).table_valued(
        column("value", JSON), joins_implicitly=True
    )
    named = [
        select(change.c.value[side].as_string())
        .select_from(owner, change)
        .where(
            owner.entity_type == entity_type,
            owner.record_type == entity_type,
            owner.entity_id.in_(with_a_value),
            change.c.value["field"].as_string() == "user_id",
        )
        for side in ("old", "new")
    ]
    today = select(cast(model.user_id, String)).where(
        cast(model.id, String).in_(with_a_value)
    )
    return union(today, *named)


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
    names = [str(u) for u in user_ids]
    ever = await session.scalars(
        select(AuditEntry.entity_id).where(
            AuditEntry.entity_type == entity_type,
            AuditEntry.record_type == entity_type,
            _some_change(
                AuditEntry,
                lambda value: and_(
                    value["field"].as_string() == "user_id",
                    or_(
                        value["old"].as_string().in_(names),
                        value["new"].as_string().in_(names),
                    ),
                ),
            ),
        )
    )
    return sorted(today | set(ever))


def _first_holder(rows: Sequence[Row], holder: uuid.UUID | None) -> str | None:
    """Who held ONE record before the first of its rows. ``holder`` is who holds it today;
    it counts only when no row names a holder."""
    named = [c for _, changes in rows for c in changes if c.get("field") == "user_id"]
    if named:
        return named[0].get("old")
    return str(holder) if holder else None


def last_written_by(
    rows: Sequence[Row], *, holder: uuid.UUID | None
) -> dict[str, str | None]:
    """Who held ONE record when each of its fields was last written, with ``rows`` and
    ``holder`` as in ``redact_while_held``. A field that no row names was written before
    the first of them."""
    holds = first = _first_holder(rows, holder)
    writers: dict[str, str | None] = defaultdict(lambda: first)
    for _, changes in rows:
        for change in changes:
            if change.get("field") == "user_id":
                holds = change.get("new")
        writers.update({str(change.get("field")): holds for change in changes})
    return writers


def redact_while_held(
    rows: Sequence[Row],
    *,
    person: uuid.UUID,
    holder: uuid.UUID | None,
    goes: Callable[[str, Any, bool], bool],
) -> list[Row]:
    """The rows of ONE record that change when the person's values in them are cleared.

    ``rows`` run from the oldest to the newest. A value belongs to whoever held the record
    when it was written. So the row that hands the record over loses one side only, and in
    a later change the ``old`` value can still be the former holder's; one that no row
    has written is the first holder's. ``holder`` is who holds the record today; it counts
    only when no row names a holder. ``goes`` says for a field, a value and whether the
    person held the record when it was written, whether the deletion clears it."""
    me = str(person)
    holds = first = _first_holder(rows, holder)
    writers: dict[str, str | None] = {}
    changed: list[Row] = []
    for entry_id, changes in rows:
        for change in changes:
            if change.get("field") == "user_id":
                holds = change.get("new")
        redacted = []
        for change in changes:
            field = str(change.get("field"))
            sides = {
                "old": writers.get(field, first),
                "new": holds,
            }
            writers[field] = holds
            redacted.append(
                change
                | {
                    side: REDACTED
                    for side, writer in sides.items()
                    if change.get(side) is not None
                    and goes(field, change[side], writer == me)
                }
            )
        if redacted != list(changes):
            changed.append((entry_id, redacted))
    return changed
