"""The migration leaves the table that decides about skipping read-only at runtime.

Default privileges give the runtime role write access to every new table. The migration
takes it away again, so the API cannot forge a record that makes a release skip its
migrations. ``infra/postgres/grant-api-runtime.sh`` does the same again at each deploy;
this test does not run it. Everything happens in one transaction that is rolled back.
"""

import os
import uuid

import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import text

from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database

REVISION = "schemahistoryrelease20270113"
TABLE = "public.schema_history_release"
WRITES = ("INSERT", "UPDATE", "DELETE")


@pytest.mark.usefixtures("db_async")
async def test_the_runtime_role_reads_the_record_and_cannot_write_it() -> None:
    require_owned_database(settings.POSTGRES_DB, os.environ)
    script = ScriptDirectory.from_config(Config("alembic.ini"))
    target = script.get_revision(REVISION)
    assert target is not None
    migration = target.module
    role = f"runtime_{uuid.uuid4().hex[:12]}"
    with engine.connect() as connection:
        transaction = connection.begin()
        try:
            connection.execute(text("SET LOCAL lock_timeout = '5s'"))
            connection.execute(text(f"CREATE ROLE {role}"))
            for grantee in (role, "PUBLIC"):
                connection.execute(
                    text(
                        "ALTER DEFAULT PRIVILEGES IN SCHEMA public "
                        f"GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO {grantee}"
                    )
                )
            with Operations.context(MigrationContext.configure(connection)):
                migration.downgrade()
                migration.upgrade()
            held = {
                privilege
                for privilege in ("SELECT", *WRITES)
                if connection.execute(
                    text("SELECT has_table_privilege(:role, :table, :privilege)"),
                    {"role": role, "table": TABLE, "privilege": privilege},
                ).scalar()
            }
        finally:
            transaction.rollback()
    assert held == {"SELECT"}
