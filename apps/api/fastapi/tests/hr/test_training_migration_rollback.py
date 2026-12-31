"""The lesson migrations keep recorded work when rolling back."""

import os

import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database
from tests.hr.test_training_checks import FILE, answer, course, load
from tests.hr.test_training_lessons import Office, office

__all__ = ["office"]


@pytest.fixture
async def rollback_training(db_async: AsyncSession):
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    with engine.connect() as connection:
        transaction = connection.begin()
        try:
            connection.execute(text("SET LOCAL lock_timeout = '5s'"))
            with Operations.context(MigrationContext.configure(connection)):
                yield connection, scripts
        finally:
            transaction.rollback()


async def test_rollback_reports_rows_and_leaves_the_schema_intact(
    rollback_training, office: Office
) -> None:
    await load(office, FILE)
    [lesson] = (await course(office))["lessons"]
    await office.path(lesson_ids=[lesson["id"]])
    await office.level(office.manager, office.learner, lesson["id"], "seen")
    await answer(office, lesson, 1, 1)
    connection, scripts = rollback_training
    connection.execute(
        text(
            "UPDATE hr.training_lesson "
            "SET recording_url = 'https://example.org/recording'"
        )
    )
    for revision, expected in (
        ("checks", ("check results 1", "questions 2")),
        ("lessontext", ("lesson texts 1", "recording links 1")),
        ("lessons", ("training_lesson 1", "training_path 1", "training_level_entry 1")),
    ):
        with pytest.raises(RuntimeError) as refusal:
            scripts.get_revision(f"hrtraining{revision}20270115").module.downgrade()
        assert all(count in str(refusal.value) for count in expected)
    assert connection.execute(
        text(
            "SELECT body, recording_url, json_array_length(questions) FROM hr.training_lesson"
        )
    ).one() == ("Read this.", "https://example.org/recording", 2)
    assert (
        connection.execute(
            text("SELECT count(*) FROM hr.training_check_result")
        ).scalar_one()
        == 1
    )


async def test_empty_training_tables_still_downgrade(rollback_training) -> None:
    connection, scripts = rollback_training
    for revision in ("checks", "lessontext", "lessons"):
        scripts.get_revision(f"hrtraining{revision}20270115").module.downgrade()
    for table in ("training_check_result", "training_level_entry", "training_lesson"):
        assert (
            connection.execute(
                text("SELECT to_regclass(:table)"), {"table": f"hr.{table}"}
            ).scalar_one()
            is None
        )
