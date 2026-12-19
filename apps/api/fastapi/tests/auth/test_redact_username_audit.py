"""A deleted account's username audit rows lose its names (#2692)."""

import os
import uuid
from collections.abc import AsyncIterator
from typing import Any

import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.audit.models import AuditEntry
from src.auth import service, usernames
from src.auth.models import DeletedUsernameHold, User
from src.config import settings
from src.database import engine
from src.utils.email_hash import hash_username
from tests.audit_triggers import audit_trigger_lifted
from tests.database_target import require_owned_database
from tests.factories import make_user

MARK = usernames.REDACTED


async def _history(db: AsyncSession, user: User, names: list[str]) -> None:
    """First choice, a fix, then a support change: all three actions."""
    await usernames.choose_own(session=db, user=user, raw=names[0])
    await usernames.choose_own(session=db, user=user, raw=names[1])
    admin = await make_user(db, superuser=True)
    await usernames.admin_change(
        session=db, actor=admin, user=user, raw=names[2], reason="requested"
    )


async def _rows(db: AsyncSession, user_id: uuid.UUID) -> list[AuditEntry]:
    db.expire_all()
    result = await db.execute(
        select(AuditEntry)
        .where(
            AuditEntry.entity_id == str(user_id),
            AuditEntry.record_type == "username",
        )
        .order_by(AuditEntry.created_at)
    )
    return list(result.scalars())


def _name_values(entry: AuditEntry) -> list[Any]:
    return [
        v
        for c in entry.changes
        if c["field"] == "username"
        for v in (c["old"], c["new"])
    ]


@pytest.mark.asyncio
async def test_deletion_redacts_every_username_value(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    user_id = user.id
    await _history(db_async, user, ["zed_one", "zed_two", "zed_three"])
    before = await _rows(db_async, user_id)
    assert {r.action for r in before} == {
        "username_chosen",
        "username_changed",
        "username_admin",
    }
    meta = [(r.id, r.action, r.actor_user_id, r.created_at) for r in before]
    user = await db_async.get(User, user_id)
    assert user is not None

    await service.delete_user(session=db_async, user=user)

    after = await _rows(db_async, user_id)
    assert [(r.id, r.action, r.actor_user_id, r.created_at) for r in after] == meta
    for row in after:
        assert _name_values(row) == [MARK, MARK]
    admin_row = next(r for r in after if r.action == "username_admin")
    assert {"field": "reason", "old": None, "new": "requested", "sensitive": True} in [
        {k: c[k] for k in ("field", "old", "new", "sensitive")}
        for c in admin_row.changes
    ]


@pytest.mark.asyncio
async def test_other_accounts_rows_are_untouched(db_async: AsyncSession) -> None:
    gone = await make_user(db_async)
    kept = await make_user(db_async)
    await usernames.choose_own(session=db_async, user=gone, raw="gone_name")
    await usernames.choose_own(session=db_async, user=kept, raw="kept_name")

    await service.delete_user(session=db_async, user=gone)

    rows = await _rows(db_async, kept.id)
    assert len(rows) == 1
    assert "kept_name" in _name_values(rows[0])


@pytest.mark.asyncio
async def test_hold_still_blocks_the_name(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    await usernames.choose_own(session=db_async, user=user, raw="held_name")
    user = await db_async.get(User, user.id)
    assert user is not None
    await service.delete_user(session=db_async, user=user)

    db_async.expire_all()
    assert await db_async.get(DeletedUsernameHold, hash_username("held_name"))
    other = await make_user(db_async)
    with pytest.raises(Exception, match=r"taken|available|unavailable|held") as err:
        await usernames.choose_own(session=db_async, user=other, raw="held_name")
    assert getattr(err.value, "status_code", 409) in (409, 400, 403)


@pytest.fixture
async def backfill(db_async: AsyncSession) -> AsyncIterator[Any]:
    user = await make_user(db_async)
    await usernames.choose_own(session=db_async, user=user, raw="old_backfill")
    await service.delete_user(session=db_async, user=user)
    live = await make_user(db_async)
    await usernames.choose_own(session=db_async, user=live, raw="live_backfill")
    # Put the plain names back, as a deletion before #2692 left them. Only values
    # inside changes move, so the redaction setting lets it through (#2920).
    await db_async.execute(
        text("SELECT set_config(:name, 'on', true)"),
        {"name": audit_service.REDACT_SETTING},
    )
    await db_async.execute(
        text(
            "UPDATE audit_entry SET changes = CAST(:c AS json) "
            "WHERE entity_id = :i AND record_type = 'username'"
        ),
        {
            "c": '[{"field": "username", "old": "a", "new": "old_backfill", '
            '"sensitive": true}]',
            "i": str(user.id),
        },
    )
    await db_async.commit()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    revision = scripts.get_revision("redactusernames20261206")
    assert revision is not None
    with engine.connect() as connection:
        transaction = connection.begin()
        try:
            context = MigrationContext.configure(connection)
            # The backfill ran before audit_entry refused updates (#2920).
            with Operations.context(context), audit_trigger_lifted(connection):
                yield revision.module, connection, user, live
        finally:
            transaction.rollback()


def _values(connection: Any, user_id: uuid.UUID) -> list[Any]:
    rows = connection.execute(
        select(AuditEntry.changes).where(
            AuditEntry.entity_id == str(user_id), AuditEntry.record_type == "username"
        )
    ).all()
    return [v for (changes,) in rows for c in changes for v in (c["old"], c["new"])]


@pytest.mark.usefixtures("test_database")
@pytest.mark.asyncio
async def test_backfill_is_idempotent(backfill: Any) -> None:
    module, connection, deleted, live = backfill
    assert "old_backfill" in _values(connection, deleted.id)

    module.upgrade()
    once = _values(connection, deleted.id)
    module.upgrade()

    assert once == [MARK, MARK]
    assert _values(connection, deleted.id) == once
    assert "live_backfill" in _values(connection, live.id)
