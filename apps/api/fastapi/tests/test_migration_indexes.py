"""Rehearse the concurrent-index repair helpers (#3162).

A failed ``REINDEX INDEX CONCURRENTLY`` leaves an INVALID ``<name>_ccnew`` index. The
rehearsal makes the same leftovers by failing a concurrent UNIQUE build on duplicate
rows (which also leaves an INVALID index), on a throwaway table, over an autocommit
connection because CONCURRENTLY cannot run inside a transaction.
"""

import os
from collections.abc import AsyncIterator

import pytest
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError, OperationalError
from sqlalchemy.ext.asyncio import AsyncSession

from src.config import settings
from src.database import engine
from src.migration_indexes import drop_invalid_ccnew_indexes, repair_invalid_index
from tests.database_target import require_owned_database

TABLE = "ccnew_probe"
INDEX = "ccnew_probe_c_idx"


@pytest.fixture
async def probe(db_async: AsyncSession) -> AsyncIterator[Connection]:
    # REINDEX CONCURRENTLY waits for older transactions, so end the fixture's own.
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        connection.execute(text(f"DROP TABLE IF EXISTS {TABLE}"))
        connection.execute(text(f"CREATE TABLE {TABLE} (c integer)"))
        connection.execute(text("INSERT INTO ccnew_probe VALUES (1), (1)"))
        try:
            yield connection
        finally:
            connection.execute(text(f"DROP TABLE IF EXISTS {TABLE}"))


def _fail_build(connection: Connection, name: str) -> None:
    """Leave an INVALID index called ``name`` (duplicates break a UNIQUE build)."""
    with pytest.raises((DBAPIError, OperationalError)):
        connection.execute(
            text(f"CREATE UNIQUE INDEX CONCURRENTLY {name} ON {TABLE} (c)")
        )


def _remove_duplicate(connection: Connection) -> None:
    connection.execute(
        text("DELETE FROM ccnew_probe WHERE ctid = (SELECT max(ctid) FROM ccnew_probe)")
    )


def _indexes(connection: Connection) -> dict[str, bool]:
    rows = connection.execute(
        text(
            "SELECT c.relname, i.indisvalid FROM pg_index i "
            "JOIN pg_class c ON c.oid = i.indexrelid "
            "JOIN pg_class t ON t.oid = i.indrelid WHERE t.relname = :table"
        ),
        {"table": TABLE},
    )
    return dict(rows.all())


def test_drops_every_invalid_ccnew_leftover_and_nothing_else(probe: Connection):
    _fail_build(probe, INDEX)
    _fail_build(probe, f"{INDEX}_ccnew")
    _fail_build(probe, f"{INDEX}_ccnew1")
    _fail_build(probe, "ccnew_probe_other_idx")  # invalid, but not a leftover of INDEX
    probe.execute(text(f"CREATE INDEX {INDEX}_ccnew2 ON {TABLE} (c)"))  # valid

    dropped = drop_invalid_ccnew_indexes(probe, TABLE, INDEX)

    assert sorted(dropped) == [f"{INDEX}_ccnew", f"{INDEX}_ccnew1"]
    assert set(_indexes(probe)) == {INDEX, "ccnew_probe_other_idx", f"{INDEX}_ccnew2"}


def test_repair_clears_leftovers_then_rebuilds_the_invalid_index(probe: Connection):
    _fail_build(probe, INDEX)
    _fail_build(probe, f"{INDEX}_ccnew")
    _remove_duplicate(probe)

    repair_invalid_index(probe, TABLE, INDEX)

    assert _indexes(probe) == {INDEX: True}


def test_repair_leaves_a_valid_index_alone(probe: Connection):
    _remove_duplicate(probe)
    probe.execute(text(f"CREATE UNIQUE INDEX {INDEX} ON {TABLE} (c)"))
    before = probe.scalar(
        text("SELECT oid FROM pg_class WHERE relname = :n"), {"n": INDEX}
    )

    repair_invalid_index(probe, TABLE, INDEX)

    after = probe.scalar(
        text("SELECT oid FROM pg_class WHERE relname = :n"), {"n": INDEX}
    )
    assert after == before


@pytest.fixture
async def schema_probe(probe: Connection) -> AsyncIterator[Connection]:
    """The same table in a non-default schema, as ``hr`` and ``bookings`` are."""
    probe.execute(text("DROP SCHEMA IF EXISTS ccnew_other CASCADE"))
    probe.execute(text("CREATE SCHEMA ccnew_other"))
    probe.execute(text(f"CREATE TABLE ccnew_other.{TABLE} (c integer)"))
    probe.execute(text("INSERT INTO ccnew_other.ccnew_probe VALUES (1), (1)"))
    try:
        yield probe
    finally:
        probe.execute(text("DROP SCHEMA IF EXISTS ccnew_other CASCADE"))


def test_repair_works_in_another_schema(schema_probe: Connection):
    connection = schema_probe
    for name in (INDEX, f"{INDEX}_ccnew"):
        with pytest.raises((DBAPIError, OperationalError)):
            connection.execute(
                text(
                    f"CREATE UNIQUE INDEX CONCURRENTLY {name} ON ccnew_other.{TABLE} (c)"
                )
            )
    connection.execute(
        text(
            "DELETE FROM ccnew_other.ccnew_probe "
            "WHERE ctid = (SELECT max(ctid) FROM ccnew_other.ccnew_probe)"
        )
    )

    repair_invalid_index(connection, TABLE, INDEX, schema="ccnew_other")

    rows = connection.execute(
        text(
            "SELECT c.relname, i.indisvalid FROM pg_index i "
            "JOIN pg_class c ON c.oid = i.indexrelid "
            "WHERE c.relnamespace = 'ccnew_other'::regnamespace"
        )
    )
    assert dict(rows.all()) == {INDEX: True}
