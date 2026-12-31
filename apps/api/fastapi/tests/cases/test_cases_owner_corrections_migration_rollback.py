"""Rehearse the Cases downgrade in a transaction that rolls back."""

import os

import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import inspect, text

from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database

ACTION_HISTORY = text(
    "SELECT id, doer_ids, worker_ids, owner_corrections FROM cases.action ORDER BY id"
)


@pytest.fixture
async def cases_owner_corrections_migration(db_async):
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    revision = scripts.get_revision("casesownercorrect20270115")
    assert revision is not None
    migration = revision.module
    with engine.connect() as connection:
        transaction = connection.begin()
        try:
            connection.execute(text("SET LOCAL lock_timeout = '5s'"))
            with Operations.context(MigrationContext.configure(connection)):
                migration.downgrade()
                connection.execute(
                    text(
                        "INSERT INTO org.organisation "
                        "(id, slug, name, kind, status, created_at, updated_at) VALUES "
                        "('org_caseroll', 'caseroll', 'Case Roll', 'business', 'active', now(), now())"
                    )
                )
                connection.execute(
                    text(
                        "INSERT INTO cases.case "
                        "(id, organisation_id, programme, reference, title, status, reported_by, "
                        "closed_no_risk, created_at, updated_at) VALUES "
                        "('cas_roll', 'org_caseroll', 'safety', 'SAF-2026-0001', 'Repair', "
                        "'reported', gen_random_uuid(), false, now(), now())"
                    )
                )
                connection.execute(
                    text(
                        "INSERT INTO cases.action "
                        "(id, case_id, organisation_id, programme, title, owner_user_id, "
                        "due_date, status, doer_ids, created_by, created_at, updated_at) "
                        "SELECT actions.id, c.id, c.organisation_id, c.programme, 'Repair', "
                        "c.reported_by, current_date, 'open', "
                        "CASE WHEN actions.id = 'copied' THEN jsonb_build_array(c.reported_by::text) "
                        "ELSE '[]' END, "
                        "c.reported_by, now(), now() FROM cases.case AS c "
                        "CROSS JOIN (VALUES ('copied'), ('passed'), ('worked')) AS actions(id) "
                        "WHERE c.id = 'cas_roll'"
                    )
                )
                migration.upgrade()
                # A handover adds an earlier owner without adding a worker.
                connection.execute(
                    text(
                        "UPDATE cases.action SET doer_ids = jsonb_build_array(gen_random_uuid()::text) "
                        "WHERE id = 'passed'"
                    )
                )
                yield connection, migration
        finally:
            transaction.rollback()


@pytest.mark.parametrize(
    ("correct", "work", "found"),
    [
        (True, False, "owner correction statements 2"),
        (False, True, "actions with recorded workers 1"),
        (True, True, "owner correction statements 2, actions with recorded workers 1"),
    ],
)
def test_downgrade_refuses_before_drops(
    cases_owner_corrections_migration, correct, work, found
):
    connection, migration = cases_owner_corrections_migration
    if correct:
        connection.execute(
            text(
                "UPDATE cases.action SET owner_corrections = jsonb_build_array("
                "jsonb_build_object('user_id', gen_random_uuid()), "
                "jsonb_build_object('user_id', gen_random_uuid())) WHERE id = 'passed'"
            )
        )
    if work:
        connection.execute(
            text(
                "UPDATE cases.action SET "
                "doer_ids = jsonb_build_array(owner_user_id::text, gen_random_uuid()::text), "
                "worker_ids = jsonb_build_array(owner_user_id::text) "
                "WHERE id = 'worked'"
            )
        )
    before = connection.execute(ACTION_HISTORY).all()

    with pytest.raises(RuntimeError) as error:
        migration.downgrade()

    assert str(error.value) == f"Downgrade refused. Found {found}."
    assert connection.execute(ACTION_HISTORY).all() == before


def test_downgrade_keeps_earlier_owners(cases_owner_corrections_migration):
    connection, migration = cases_owner_corrections_migration
    before = connection.execute(ACTION_HISTORY).all()
    assert before[0].doer_ids
    assert before[0].worker_ids == before[0].doer_ids
    assert before[1].doer_ids
    assert before[1].worker_ids == []

    migration.downgrade()

    columns = inspect(connection).get_columns("action", schema="cases")
    assert {"worker_ids", "owner_corrections"}.isdisjoint(c["name"] for c in columns)
    assert connection.execute(
        text("SELECT id, doer_ids FROM cases.action ORDER BY id")
    ).all() == [(row.id, row.doer_ids) for row in before]
