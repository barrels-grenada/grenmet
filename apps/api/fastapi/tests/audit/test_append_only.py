"""The audit tables refuse UPDATE and DELETE in the database (#2920).

``audit_entry`` lets through only a redaction (``audit.service.redact_changes``)
and the ``ON DELETE SET NULL`` of an erased actor; ``baseline_audit`` refuses both.
"""

import uuid
from typing import Any

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.audit.models import AuditEntry, SetupAudit
from tests.factories import make_user

CHANGES: list[dict[str, Any]] = [
    {"field": "phone", "old": "473-555-0100", "new": "473-555-0199"},
    {"field": "city", "old": "St. George's", "new": "Grenville"},
]


async def _entry(
    db: AsyncSession, *, actor_user_id: uuid.UUID | None = None
) -> uuid.UUID:
    audit_service.stage_entry(
        db,
        entity_type="employee",
        entity_id=str(uuid.uuid4()),
        record_type="user_profile",
        record_id=str(uuid.uuid4()),
        action="update",
        changes=CHANGES,
        actor_user_id=actor_user_id,
    )
    await db.commit()
    entry = await db.scalar(
        select(AuditEntry).order_by(AuditEntry.created_at.desc()).limit(1)
    )
    assert entry is not None
    return entry.id


async def _refused(db: AsyncSession, sql: str, params: dict[str, Any]) -> None:
    with pytest.raises(DBAPIError, match="append-only"):
        await db.execute(text(sql), params)
    await db.rollback()


async def _row(db: AsyncSession, entry_id: uuid.UUID) -> AuditEntry:
    db.expire_all()
    entry = await db.get(AuditEntry, entry_id)
    assert entry is not None
    return entry


async def test_insert_works_and_update_and_delete_are_refused(
    db_async: AsyncSession,
) -> None:
    entry_id = await _entry(db_async)
    params = {"id": entry_id}
    await _refused(
        db_async, "UPDATE audit_entry SET action = 'create' WHERE id = :id", params
    )
    await _refused(
        db_async,
        "UPDATE audit_entry SET changes = CAST('[]' AS json) WHERE id = :id",
        params,
    )
    await _refused(db_async, "DELETE FROM audit_entry WHERE id = :id", params)
    entry = await _row(db_async, entry_id)
    assert entry.action == "update"
    assert entry.changes == CHANGES


async def test_redaction_rewrites_values_only(db_async: AsyncSession) -> None:
    entry_id = await _entry(db_async)
    redacted = [{**c, "old": "[redacted]", "new": "[redacted]"} for c in CHANGES]
    await audit_service.redact_changes(db_async, entry_id=entry_id, changes=redacted)
    await db_async.commit()
    entry = await _row(db_async, entry_id)
    assert entry.changes == redacted
    assert entry.action == "update"


async def test_redaction_setting_is_off_again_after_the_rewrite(
    db_async: AsyncSession,
) -> None:
    entry_id = await _entry(db_async)
    await audit_service.redact_changes(db_async, entry_id=entry_id, changes=CHANGES)
    # Same transaction: a later plain update is refused again.
    await _refused(
        db_async,
        "UPDATE audit_entry SET changes = CAST('[]' AS json) WHERE id = :id",
        {"id": entry_id},
    )


@pytest.mark.parametrize(
    "sql",
    [
        # Another column, even with the setting on.
        "UPDATE audit_entry SET action = 'create' WHERE id = :id",
        # Dropping a changed field is not a redaction.
        "UPDATE audit_entry SET changes = CAST('[]' AS json) WHERE id = :id",
        # Nor is renaming one.
        "UPDATE audit_entry SET changes = CAST("
        '\'[{"field": "x"}, {"field": "city"}]\' AS json) WHERE id = :id',
        "DELETE FROM audit_entry WHERE id = :id",
    ],
)
async def test_the_redaction_setting_allows_nothing_else(
    db_async: AsyncSession, sql: str
) -> None:
    entry_id = await _entry(db_async)
    await db_async.execute(
        text("SELECT set_config(:name, 'on', true)"),
        {"name": audit_service.REDACT_SETTING},
    )
    await _refused(db_async, sql, {"id": entry_id})


async def test_erasing_the_actor_clears_only_the_link(db_async: AsyncSession) -> None:
    actor = await make_user(db_async)
    actor_id = actor.id
    entry_id = await _entry(db_async, actor_user_id=actor_id)
    # While the account exists, the link cannot be cleared by hand.
    await _refused(
        db_async,
        "UPDATE audit_entry SET actor_user_id = NULL WHERE id = :id",
        {"id": entry_id},
    )
    await db_async.execute(text('DELETE FROM "user" WHERE id = :id'), {"id": actor_id})
    await db_async.commit()
    entry = await _row(db_async, entry_id)
    assert entry.actor_user_id is None
    assert entry.changes == CHANGES


async def test_baseline_audit_is_read_only(db_async: AsyncSession) -> None:
    actor = await make_user(db_async)
    row_id = uuid.uuid4()
    db_async.add(
        SetupAudit(id=row_id, actor_id=actor.id, action="staff.add", details={"a": 1})
    )
    await db_async.commit()
    params = {"id": row_id}
    for sql in (
        "UPDATE baseline_audit SET action = 'x' WHERE id = :id",
        "DELETE FROM baseline_audit WHERE id = :id",
    ):
        with pytest.raises(DBAPIError, match="read-only"):
            await db_async.execute(text(sql), params)
        await db_async.rollback()
    db_async.expire_all()
    assert (await db_async.get(SetupAudit, row_id)) is not None
