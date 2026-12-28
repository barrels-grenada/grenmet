"""Rehearse the platform-organisation migration inside a rolled-back transaction."""

import os
from uuid import uuid4

import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import text

from src.config import settings
from tests.database_target import require_owned_database, template_target
from tests.migration_rehearsal import history_turn

REVISION = "platformorgs20261018"


@pytest.fixture
def rehearsal_engine(test_database):
    """A private clone of the migrated template database.

    The downgrade drops schemas with CASCADE, which takes locks that any other
    connection to the worker database (a pooled async connection left by an earlier
    test) can deadlock with. A clone nobody else connects to cannot (#2434)."""
    assert test_database is None
    import psycopg
    from psycopg.conninfo import make_conninfo
    from sqlalchemy import create_engine
    from sqlalchemy.engine import make_url

    require_owned_database(settings.POSTGRES_DB, os.environ)
    template = template_target(
        os.environ["VERIFY_DB_BASE"], os.environ["VERIFY_RUN_ID"]
    )
    name = f"{os.environ['VERIFY_DB_BASE']}_rehearsal_{uuid4().hex}"
    admin_dsn = make_conninfo(
        host=settings.POSTGRES_SERVER,
        port=settings.POSTGRES_PORT,
        user=settings.POSTGRES_USER,
        password=settings.POSTGRES_PASSWORD,
        dbname="postgres",
    )
    with psycopg.connect(admin_dsn, autocommit=True) as admin:
        # The same lock the bootstrap holds while it clones the template.
        admin.execute("SELECT pg_advisory_lock(hashtext(%s))", (template,))
        try:
            if not admin.execute(
                "SELECT 1 FROM pg_database WHERE datname = %s", (template,)
            ).fetchone():
                # The suite drops the shared template only after the last worker's
                # database is gone (conftest ``_cleanup_test_database``, under this
                # lock), so while this worker runs the template exists. If it does
                # not, something else removed it: fail loudly, never skip.
                pytest.fail(
                    f"The shared template database {template} is missing; the "
                    "migration rehearsal cannot clone it"
                )
            admin.execute(
                psycopg.sql.SQL("CREATE DATABASE {} TEMPLATE {}").format(
                    psycopg.sql.Identifier(name), psycopg.sql.Identifier(template)
                )
            )
        finally:
            admin.execute("SELECT pg_advisory_unlock(hashtext(%s))", (template,))
    engine = create_engine(
        make_url(str(settings.SQLALCHEMY_DATABASE_URI)).set(database=name)
    )
    try:
        yield engine
    finally:
        engine.dispose()
        with psycopg.connect(admin_dsn, autocommit=True) as admin:
            admin.execute(
                psycopg.sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(
                    psycopg.sql.Identifier(name)
                )
            )


@pytest.fixture
def before_migration(rehearsal_engine):
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    target = scripts.get_revision(REVISION)
    assert target is not None
    with history_turn(), rehearsal_engine.connect() as connection:
        transaction = connection.begin()
        try:
            connection.execute(text("SET LOCAL lock_timeout = '5s'"))
            connection.execute(text("SET LOCAL statement_timeout = '30s'"))
            context = MigrationContext.configure(connection)
            with Operations.context(context):
                for revision in scripts.iterate_revisions(
                    context.get_current_heads(), target.down_revision
                ):
                    revision.module.downgrade()
                yield connection, target.module
        finally:
            transaction.rollback()


def _org_schema_exists(connection) -> bool:
    return bool(
        connection.execute(
            text("SELECT 1 FROM pg_namespace WHERE nspname = 'org'")
        ).scalar()
    )


def test_downgrade_removes_only_the_org_schema(before_migration):
    connection, _ = before_migration
    assert not _org_schema_exists(connection)
    assert (
        connection.execute(text("SELECT count(*) FROM hr.organisation")).scalar_one()
        >= 1
    )


def test_upgrade_backfills_one_row_per_hr_organisation(before_migration):
    connection, migration = before_migration
    connection.execute(
        text(
            "INSERT INTO hr.organisation (id, code, name) VALUES "
            "('barrels', 'BARRELS', 'Barrels Grenada'), "
            "('St_Mary-1', 'SM', 'St Mary Co')"
        )
    )
    migration.upgrade()
    rows = {
        row.id: row
        for row in connection.execute(
            text("SELECT id, slug, name, kind, status FROM org.organisation")
        )
    }
    hr_ids = set(connection.execute(text("SELECT id FROM hr.organisation")).scalars())
    assert set(rows) == hr_ids
    assert rows["gaa"].kind == "client"
    assert rows["gaa"].slug == "gaa"
    assert rows["barrels"].kind == "barrels"
    assert rows["St_Mary-1"].slug == "st-mary-1"
    assert rows["St_Mary-1"].name == "St Mary Co"
    assert {row.status for row in rows.values()} == {"active"}

    migration.downgrade()
    assert not _org_schema_exists(connection)
    assert connection.execute(
        text("SELECT count(*) FROM hr.organisation")
    ).scalar_one() == len(hr_ids)
