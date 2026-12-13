"""Rehearse the provider offers migration (bookingproviderprice20261130, #2054 gap 6).

Two additive nullable columns on ``bookings.provider_service`` (a price override and a
length override, null = the service's own), each with a CHECK added NOT VALID and then
validated in an ``autocommit_block`` under a lock timeout. Like the reminder lead time
rehearsal (``test_reminder_lead_hours_migration.py``) this uses an autocommit
connection, runs each step as ``alembic/env.py`` does, and puts the schema back.
"""

import ast
import os
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from types import ModuleType

import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database

REVISION = "bookingproviderprice20261130"
PARENT = "bookingmanagesecret20261130"
COLUMNS = ("price_minor", "duration_minutes")
CHECKS = ("provider_service_price_check", "provider_service_duration_check")


def _target():
    target = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(REVISION)
    assert target is not None
    return target


@pytest.fixture
async def before_migration(
    db_async: AsyncSession,
) -> AsyncIterator[tuple[Connection, ModuleType]]:
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    target = _target()
    assert target.down_revision == PARENT
    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        # The test database sits at head, so the columns exist before the test.
        was_applied = set(COLUMNS) <= _columns(connection)
        _drop_added(connection)
        try:
            yield connection, target.module
        finally:
            _drop_added(connection)
            if was_applied:
                _run(connection, target.module.upgrade)
            connection.commit()


def _run(connection: Connection, step: Callable[[], None]) -> None:
    """Run one migration step as alembic's env.py runs it: inside begin_transaction."""
    connection.commit()
    context = MigrationContext.configure(connection)
    with Operations.context(context), context.begin_transaction():
        step()
    connection.commit()


def _drop_added(connection: Connection) -> None:
    connection.commit()
    for name in CHECKS:
        connection.execute(
            text(
                f"ALTER TABLE bookings.provider_service DROP CONSTRAINT IF EXISTS {name}"
            )
        )
    for column in COLUMNS:
        connection.execute(
            text(
                f"ALTER TABLE bookings.provider_service DROP COLUMN IF EXISTS {column}"
            )
        )
    connection.commit()


def _columns(connection: Connection) -> set[str]:
    rows = connection.execute(
        text(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'bookings' AND table_name = 'provider_service'"
        )
    )
    return {row[0] for row in rows}


def _check(connection: Connection, name: str) -> tuple[str, bool] | None:
    row = connection.execute(
        text(
            "SELECT pg_get_constraintdef(c.oid), c.convalidated FROM pg_constraint c "
            "JOIN pg_class t ON t.oid = c.conrelid "
            "JOIN pg_namespace n ON n.oid = t.relnamespace "
            "WHERE n.nspname = 'bookings' AND t.relname = 'provider_service' "
            "AND c.conname = :name"
        ),
        {"name": name},
    ).one_or_none()
    return None if row is None else (row[0], row[1])


def test_the_revision_is_in_the_chain() -> None:
    script = ScriptDirectory.from_config(Config("alembic.ini"))
    chain = {
        rev.revision for rev in script.iterate_revisions(script.get_heads(), "base")
    }
    assert REVISION in chain


def test_upgrade_adds_nullable_overrides_and_validated_checks(
    before_migration: tuple[Connection, ModuleType],
) -> None:
    connection, migration = before_migration
    assert not set(COLUMNS) & _columns(connection)
    _run(connection, migration.upgrade)

    assert set(COLUMNS) <= _columns(connection)
    nullable = dict(
        connection.execute(
            text(
                "SELECT column_name, is_nullable FROM information_schema.columns "
                "WHERE table_schema = 'bookings' AND table_name = 'provider_service'"
            )
        ).all()
    )
    # Null means "use the service's own value": every existing link stays as it is.
    assert nullable["price_minor"] == "YES"
    assert nullable["duration_minutes"] == "YES"
    for name in CHECKS:
        check = _check(connection, name)
        assert check is not None, name
        assert check[1] is True, name
    price = _check(connection, "provider_service_price_check")
    duration = _check(connection, "provider_service_duration_check")
    assert price is not None
    assert duration is not None
    assert "price_minor >= 0" in price[0]
    assert ">= 5" in duration[0]
    assert "<= 720" in duration[0]


def test_a_rerun_after_a_failed_validation_completes(
    before_migration: tuple[Connection, ModuleType],
) -> None:
    # A deploy that failed on VALIDATE leaves the columns and the NOT VALID checks
    # committed with the revision unstamped; the next run must finish the job.
    connection, migration = before_migration
    connection.execute(
        text("ALTER TABLE bookings.provider_service ADD COLUMN price_minor integer")
    )
    connection.execute(
        text(
            "ALTER TABLE bookings.provider_service ADD COLUMN duration_minutes integer"
        )
    )
    connection.execute(
        text(
            "ALTER TABLE bookings.provider_service ADD CONSTRAINT "
            "provider_service_price_check CHECK (price_minor >= 0) NOT VALID"
        )
    )
    connection.commit()
    partial = _check(connection, "provider_service_price_check")
    assert partial is not None
    assert partial[1] is False

    _run(connection, migration.upgrade)
    for name in CHECKS:
        check = _check(connection, name)
        assert check is not None, name
        assert check[1] is True, name
    # Running it once more is also harmless.
    _run(connection, migration.upgrade)
    assert set(COLUMNS) <= _columns(connection)


def test_the_validation_runs_after_the_add_has_committed() -> None:
    # Structural check of upgrade(): the NOT VALID checks are added in a statement
    # before the autocommit_block, and both VALIDATEs sit inside that block, so the
    # scan runs after the ALTER TABLE has committed (never under its lock).
    source = _target().module.__file__
    assert source is not None
    tree = ast.parse(Path(source).read_text(encoding="utf-8"))
    upgrade = next(
        node
        for node in tree.body
        if isinstance(node, ast.FunctionDef) and node.name == "upgrade"
    )
    blocks = [
        index
        for index, stmt in enumerate(upgrade.body)
        if isinstance(stmt, ast.With)
        and "autocommit_block" in ast.unparse(stmt.items[0].context_expr)
    ]
    assert len(blocks) == 1
    index = blocks[0]
    before = ast.unparse(ast.Module(body=upgrade.body[:index], type_ignores=[]))
    inside = ast.unparse(ast.Module(body=upgrade.body[index].body, type_ignores=[]))
    after = ast.unparse(ast.Module(body=upgrade.body[index + 1 :], type_ignores=[]))
    assert "NOT VALID" in before
    assert "VALIDATE CONSTRAINT" not in before
    assert "VALIDATE CONSTRAINT" in inside
    assert "ADD COLUMN" not in inside
    assert "VALIDATE CONSTRAINT" not in after


def test_downgrade_drops_only_what_it_added(
    before_migration: tuple[Connection, ModuleType],
) -> None:
    connection, migration = before_migration
    _run(connection, migration.upgrade)
    before = _columns(connection)
    _run(connection, migration.downgrade)
    after = _columns(connection)
    assert before - after == set(COLUMNS)
    assert {"provider_id", "service_id"} <= after
    assert all(_check(connection, name) is None for name in CHECKS)
