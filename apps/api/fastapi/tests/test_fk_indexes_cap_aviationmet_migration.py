"""Rehearse the cap and aviationmet foreign-key index migration (#2196).

Checks index names only (not table or column). The downgrade runs in a rolled-back
transaction; the upgrade's CONCURRENTLY builds cannot, so the migrated test database itself proves the upgrade.
"""

import os

import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import text

from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database

REVISION = "fkindexescapaviationmet20270112"
INDEXES = [
    "cap_alert_updated_by_user_id_idx",
    "cap_alert_reviewed_by_user_id_idx",
    "cap_area_predefined_area_id_idx",
    "cap_audit_event_actor_user_id_idx",
    "cap_dissemination_entry_recorded_by_user_id_idx",
    "cap_job_event_alert_id_idx",
    "cap_job_event_snapshot_id_idx",
    "cap_post_event_review_recorded_by_user_id_idx",
    "taf_supersedes_id_idx",
    "warning_supersedes_id_idx",
]


def _present(connection) -> set[str]:
    rows = connection.execute(
        text(
            "SELECT indexname FROM pg_indexes "
            "WHERE schemaname IN ('cap', 'aviationmet') AND indexname = ANY(:names)"
        ),
        {"names": INDEXES},
    )
    return {row[0] for row in rows}


@pytest.fixture
async def connection_at_head(db_async):
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    with engine.connect() as connection:
        transaction = connection.begin()
        try:
            connection.execute(text("SET LOCAL lock_timeout = '5s'"))
            yield connection
        finally:
            transaction.rollback()


def test_the_migrated_database_has_every_named_index(connection_at_head):
    assert _present(connection_at_head) == set(INDEXES)


def test_downgrade_drops_the_named_indexes(connection_at_head):
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    target = scripts.get_revision(REVISION)
    assert target is not None
    context = MigrationContext.configure(connection_at_head)
    with Operations.context(context):
        target.module.downgrade()
    assert _present(connection_at_head) == set()
