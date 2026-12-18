"""Events activity log (F7): who changed what, kept append-only.

New rows are ``audit_entry`` rows written through the audit service (#3243):
``entity_type`` is ``events.<type>`` and one ``detail`` change holds the summary,
the organiser id and the actor's capacity. Rows written before that stay in
``events.activity`` (read-only, append-only trigger) and are read with the new ones.

``record`` adds a row to the caller's session, so history commits with
the change. Summaries hold field names and short public values only (titles,
statuses, times); never names, emails or free-text bodies. Actors are auth user
ids; ``entries`` joins the actor's current profile name at read time.
"""

import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any, cast

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit
from src.organisations.capacity import ACTOR_CAPACITY_KEY, DEFAULT_CAPACITY, Capacity

from . import schemas
from .models import Activity, MemberProfile, Organiser

#: Short public values worth keeping as before/after; other fields list the name.
SHORT_FIELDS = (
    "title",
    "category",
    "parish",
    "venue",
    "admission",
    "capacity",
    "visibility",
    "status",
    "starts_at",
    "ends_at",
)


STAFF_ACTOR_NAME = "Barrels staff"
STAFF_ACTOR_ID = uuid.UUID(int=0)


def diff(before: Mapping[str, Any], after: Mapping[str, Any]) -> dict[str, object]:
    """A compact summary of what changed between two listing snapshots."""
    changed = [key for key in after if before.get(key) != after[key]]
    short = [key for key in changed if key in SHORT_FIELDS]
    return {
        "changed": changed,
        "from": {key: before.get(key) for key in short},
        "to": {key: after[key] for key in short},
    }


#: Prefix that keeps Events rows apart from other modules' entity types.
ENTITY_PREFIX = "events."
DETAIL_FIELD = "detail"
#: ``audit_entry.action`` holds the verb after the first dot (20 characters at most);
#: the full action lives in the detail change.
MAX_VERB = 20


async def record(
    db: AsyncSession,
    *,
    actor_id: uuid.UUID | None,
    action: str,
    entity_type: str,
    entity_id: str,
    organiser_id: uuid.UUID | None = None,
    summary: Mapping[str, object] | None = None,
    record_noun: str | None = None,
) -> None:
    """Add a history row to the caller's transaction (no commit).

    The row records the capacity the request acts in (``member`` or Barrels
    ``staff``, ADR-0050) from ``db.info``, set by the route's dependency."""
    noun, _, verb = action.partition(".")
    noun = record_noun or noun
    verb = verb or action
    if len(verb) > MAX_VERB:
        raise ValueError(f"Activity action {action!r} is too long for audit_entry")
    organiser = await db.get(Organiser, organiser_id) if organiser_id else None
    # The row's record is the thing the action is about (order, ticket, till, ...),
    # so (record_type, action) tells order.refunded from ticket.refunded; the
    # subject (entity_type/entity_id) stays what the history is read under.
    record_id = (summary or {}).get(f"{noun}_id", entity_id)
    audit.stage_entry(
        db,
        entity_type=f"{ENTITY_PREFIX}{entity_type}",
        entity_id=entity_id,
        record_type=f"{ENTITY_PREFIX}{noun}",
        record_id=str(record_id),
        organisation_id=organiser.organisation_id if organiser else None,
        action=verb,
        actor_user_id=actor_id,
        changes=[
            {
                "field": DETAIL_FIELD,
                "old": None,
                "new": {
                    "action": action,
                    "summary": dict(summary or {}),
                    "organiser_id": str(organiser_id) if organiser_id else None,
                    "actor_capacity": db.info.get(ACTOR_CAPACITY_KEY, DEFAULT_CAPACITY),
                },
                "sensitive": False,
            }
        ],
    )


@dataclass(frozen=True)
class _Row:
    id: uuid.UUID
    action: str
    entity_type: str
    entity_id: str
    actor_id: uuid.UUID | None
    actor_capacity: str
    summary: dict[str, object]
    created_at: datetime


def _from_audit(entry: Any) -> _Row:
    detail = next(
        (c.get("new") for c in entry.changes if c.get("field") == DETAIL_FIELD), None
    )
    detail = detail if isinstance(detail, dict) else {}
    return _Row(
        id=entry.id,
        action=str(detail.get("action") or entry.action),
        entity_type=entry.entity_type.removeprefix(ENTITY_PREFIX),
        entity_id=entry.entity_id,
        actor_id=entry.actor_user_id,
        actor_capacity=str(detail.get("actor_capacity") or DEFAULT_CAPACITY),
        summary=dict(detail.get("summary") or {}),
        created_at=entry.created_at,
    )


def _from_legacy(row: Activity) -> _Row:
    return _Row(
        id=row.id,
        action=row.action,
        entity_type=row.entity_type,
        entity_id=row.entity_id,
        actor_id=row.actor_id,
        actor_capacity=row.actor_capacity,
        summary=row.summary,
        created_at=row.created_at,
    )


async def entries(
    db: AsyncSession, *, entity_type: str, entity_id: str, limit: int = 50
) -> list[schemas.ActivityEntry]:
    current = await audit.list_for_entity(
        db,
        entity_type=f"{ENTITY_PREFIX}{entity_type}",
        entity_id=entity_id,
        limit=limit,
    )
    legacy = (
        await db.scalars(
            select(Activity)
            .where(Activity.entity_type == entity_type, Activity.entity_id == entity_id)
            .order_by(Activity.created_at.desc(), Activity.id)
            .limit(limit)
        )
    ).all()
    merged = [*(_from_audit(e) for e in current), *(_from_legacy(r) for r in legacy)]
    merged.sort(key=lambda row: str(row.id))
    merged.sort(key=lambda row: row.created_at, reverse=True)
    rows = merged[:limit]
    names = dict(
        (
            await db.execute(
                select(MemberProfile.user_id, MemberProfile.display_name).where(
                    MemberProfile.user_id.in_(
                        {
                            row.actor_id
                            for row in rows
                            if row.actor_capacity != "staff" and row.actor_id
                        }
                    )
                )
            )
        )
        .tuples()
        .all()
    )
    return [
        schemas.ActivityEntry(
            id=row.id,
            action=row.action,
            entity_type=row.entity_type,
            entity_id=row.entity_id,
            # Organiser-facing history never names Barrels staff (ADR-0050).
            actor_id=STAFF_ACTOR_ID
            if row.actor_capacity == "staff" or row.actor_id is None
            else row.actor_id,
            actor_name=(
                STAFF_ACTOR_NAME
                if row.actor_capacity == "staff"
                else names.get(row.actor_id)
                if row.actor_id
                else None
            ),
            actor_capacity=cast(Capacity, row.actor_capacity),
            summary=row.summary,
            created_at=row.created_at,
        )
        for row in rows
    ]
