"""Rehearse the newest migration down and up in a transaction that is rolled back."""

import os

import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import inspect, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database


async def test_down_is_refused_while_an_answer_names_another(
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

        def name(key: str, faults: str) -> None:
            connection.execute(
                text(
                    "UPDATE inspections.answer "
                    "SET seen_key = :key, seen_faults = CAST(:faults AS jsonb)"
                ),
                {"key": key, "faults": faults},
            )

        try:
            # Only what this test needs of the row: no parents, no other rules.
            connection.execute(text("SET LOCAL session_replication_role = replica"))
            connection.execute(text("DELETE FROM inspections.answer"))
            connection.execute(
                text(
                    "INSERT INTO inspections.answer (id, organisation_id, "
                    "inspection_id, criterion_key, client_key, request_hash, result, "
                    "photo_ids, raise_now, answered_by, client_time, received_at) "
                    "VALUES ('ian_1', gen_random_uuid(), 'ins_1', 'depth', 'k', '', "
                    "'pass', '[]', false, gen_random_uuid(), now(), now())"
                )
            )
            before = columns()
            assert (before["seen_key"], before["seen_faults"]) == (True, False)
            with Operations.context(MigrationContext.configure(connection)):
                for key, faults in (("seen", "[]"), ("", '["fault"]')):
                    name(key, faults)
                    with pytest.raises(RuntimeError, match="Downgrade refused"):
                        step.downgrade()
                name("", "[]")
                step.downgrade()
                assert not {"seen_key", "seen_faults"} & set(columns())
                step.upgrade()
            assert columns() == before
        finally:
            connection.rollback()
