"""Rehearse the newest migration down and up in a transaction that is rolled back."""

import os

from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import inspect
from sqlalchemy.ext.asyncio import AsyncSession

from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database


async def test_down_removes_what_was_seen_and_up_restores_it(
    db_async: AsyncSession,
) -> None:
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    step = scripts.get_revision("inspanswerseen20270117").module
    with engine.connect() as connection:

        def columns() -> dict[str, bool]:
            found = inspect(connection).get_columns("answer", schema="inspections")
            return {column["name"]: column["nullable"] for column in found}

        try:
            before = columns()
            assert before["seen_key"] is True
            with Operations.context(MigrationContext.configure(connection)):
                step.downgrade()
                assert "seen_key" not in columns()
                step.upgrade()
            assert columns() == before
        finally:
            connection.rollback()
