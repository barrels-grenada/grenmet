"""Rehearse auditappendonly20270105 (#2920): downgrade lifts the guard, upgrade restores it.

Autocommit connection like ``tests/test_scoped_org_wide_roles_migration.py``. The
database is at head, so the test downgrades this one step, checks the previous
state (rows can be changed again), upgrades, and always leaves the database as the
migrations at head define it: this revision creates its functions without a
``search_path``, which 2027-01-11 (#2196) pins later, so that step runs again too.
"""

import os
import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from types import ModuleType
from unittest.mock import MagicMock

import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database

REVISION = "auditappendonly20270105"
# A later revision that redefines either audit function must also run in
# _restore_head, or this file leaves the database behind head again.
PIN_REVISION = "pinfunctionsearchpath20270111"
TRIGGERS = {"audit_entry_append_only", "baseline_audit_read_only"}


def _module(revision: str = REVISION) -> ModuleType:
    target = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(revision)
    assert target is not None
    return target.module


def _run(connection: Connection, step: Callable[[], None]) -> None:
    connection.commit()
    context = MigrationContext.configure(connection)
    with Operations.context(context), context.begin_transaction():
        step()
    connection.commit()


def _triggers(connection: Connection) -> set[str]:
    rows = connection.execute(
        text("SELECT tgname FROM pg_trigger WHERE tgname = ANY(:names)"),
        {"names": list(TRIGGERS)},
    ).scalars()
    return set(rows)


def _insert(connection: Connection) -> uuid.UUID:
    entry_id = uuid.uuid4()
    connection.execute(
        text(
            "INSERT INTO audit_entry (id, entity_type, entity_id, record_type, "
            "record_id, action, changes, created_at) VALUES (:id, 'mig', 'mig', "
            "'mig', 'mig', 'create', CAST('[]' AS json), now())"
        ),
        {"id": entry_id},
    )
    return entry_id


def _restore_head(connection: Connection) -> None:
    """Both audit functions and their triggers as the migrations at head leave them."""
    if _triggers(connection) != TRIGGERS:
        _run(connection, _module().upgrade)
    _run(connection, _module(PIN_REVISION).upgrade)


@contextmanager
def _head_restored(connection: Connection) -> Iterator[None]:
    """Restore head after the block. A failure in the block stays the one reported."""
    try:
        yield
    except BaseException as first:
        try:
            _restore_head(connection)
        except SQLAlchemyError as second:
            first.add_note(f"Restoring head also failed: {second!r}")
        raise
    else:
        _restore_head(connection)


def test_a_failed_restore_keeps_the_first_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def broken(_connection: Connection) -> None:
        raise SQLAlchemyError("pin failed")

    monkeypatch.setattr(f"{__name__}._restore_head", broken)

    with (
        pytest.raises(AssertionError, match="first failure") as caught,
        _head_restored(MagicMock(spec=Connection)),
    ):
        raise AssertionError("first failure")

    assert "pin failed" in "".join(caught.value.__notes__)


def test_the_revision_follows_the_previous_head() -> None:
    script = ScriptDirectory.from_config(Config("alembic.ini"))
    target = script.get_revision(REVISION)
    assert target is not None
    assert target.down_revision == "scopedorgwide20270104"


async def test_downgrade_restores_the_previous_state_and_upgrade_the_guard(
    db_async: AsyncSession,
) -> None:
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        assert _triggers(connection) == TRIGGERS
        with _head_restored(connection):
            _run(connection, _module().downgrade)
            assert _triggers(connection) == set()
            # Before this revision, rows could be changed and removed.
            entry_id = _insert(connection)
            connection.execute(
                text("UPDATE audit_entry SET action = 'update' WHERE id = :id"),
                {"id": entry_id},
            )
            connection.execute(
                text("DELETE FROM audit_entry WHERE id = :id"), {"id": entry_id}
            )
            _run(connection, _module().upgrade)
            assert _triggers(connection) == TRIGGERS
            entry_id = _insert(connection)
            with pytest.raises(DBAPIError, match="append-only"):
                connection.execute(
                    text("DELETE FROM audit_entry WHERE id = :id"), {"id": entry_id}
                )
