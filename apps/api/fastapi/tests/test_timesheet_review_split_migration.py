"""Rehearse the timesheet review key split migration (timesheetreviewsplits20261224, #3424).

Every role that held timesheet.approve must hold the four split keys after the
migration, and no other role gains anything, so nobody gains or loses access.
Uses an autocommit connection like ``tests/test_cap_cancel_expire_migration.py``.
"""

import os
import uuid
from collections.abc import AsyncIterator, Callable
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

REVISION = "timesheetreviewsplits20261224"
SPLITS = {
    "timesheet.approve": {
        "timesheet.review.reject",
        "timesheet.review.return",
        "attendance.punches.approve",
        "attendance.punches.reject",
    }
}
NEW_KEYS = sorted({key for keys in SPLITS.values() for key in keys})


def _run(connection: Connection, step: Callable[[], None]) -> None:
    connection.commit()
    context = MigrationContext.configure(connection)
    with Operations.context(context), context.begin_transaction():
        step()
    connection.commit()


def _held(connection: Connection, role_id: uuid.UUID) -> set[str]:
    rows = connection.execute(
        text(
            "SELECT permission.key FROM role_permission "
            "JOIN permission ON permission.id = role_permission.permission_id "
            "WHERE role_permission.role_id = :role_id"
        ),
        {"role_id": role_id},
    )
    return {row[0] for row in rows}


@pytest.fixture
async def holders(
    db_async: AsyncSession,
) -> AsyncIterator[tuple[Connection, ModuleType, dict[str, uuid.UUID], uuid.UUID]]:
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    target = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(REVISION)
    assert target is not None
    by_old = {old: uuid.uuid4() for old in SPLITS}
    bystander = uuid.uuid4()
    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        for role_id in (*by_old.values(), bystander):
            connection.execute(
                text(
                    "INSERT INTO role (id, name, description, created_at, updated_at) "
                    "VALUES (:id, :name, '', NOW(), NOW())"
                ),
                {"id": role_id, "name": f"MIGTEST_{role_id.hex[:8]}"},
            )
        for old, role_id in by_old.items():
            connection.execute(
                text(
                    "INSERT INTO permission (id, key, action, entity, access, "
                    "description, created_at, updated_at) "
                    "VALUES (gen_random_uuid(), :key, 'x', 'hr', 'any', 'old', "
                    "NOW(), NOW()) ON CONFLICT (key) DO NOTHING"
                ),
                {"key": old},
            )
            connection.execute(
                text(
                    "INSERT INTO role_permission (role_id, permission_id) "
                    "SELECT :role_id, id FROM permission WHERE key = :key"
                ),
                {"role_id": role_id, "key": old},
            )
        # Put the database back to its state before the migration for these roles.
        connection.execute(
            text(
                "DELETE FROM role_permission WHERE role_id = ANY(:ids) AND "
                "permission_id IN (SELECT id FROM permission WHERE key = ANY(:keys))"
            ),
            {"ids": list(by_old.values()), "keys": NEW_KEYS},
        )
        try:
            yield connection, target.module, by_old, bystander
        finally:
            for role_id in (*by_old.values(), bystander):
                connection.execute(
                    text("DELETE FROM role_permission WHERE role_id = :id"),
                    {"id": role_id},
                )
                connection.execute(
                    text("DELETE FROM role WHERE id = :id"), {"id": role_id}
                )


def test_the_revision_follows_the_previous_head() -> None:
    script = ScriptDirectory.from_config(Config("alembic.ini"))
    target = script.get_revision(REVISION)
    assert target is not None
    assert target.down_revision == "capdeliveryretry20261231"


def test_every_old_key_holder_gains_exactly_the_split_keys(
    holders: tuple[Connection, ModuleType, dict[str, uuid.UUID], uuid.UUID],
) -> None:
    connection, migration, by_old, bystander = holders
    _run(connection, migration.upgrade)
    for old, role_id in by_old.items():
        assert _held(connection, role_id) == {old, *SPLITS[old]}, old
    assert _held(connection, bystander) == set()


def test_a_rerun_changes_nothing(
    holders: tuple[Connection, ModuleType, dict[str, uuid.UUID], uuid.UUID],
) -> None:
    connection, migration, by_old, _bystander = holders
    _run(connection, migration.upgrade)
    _run(connection, migration.upgrade)
    for old, role_id in by_old.items():
        assert _held(connection, role_id) == {old, *SPLITS[old]}, old


def test_a_stage_only_approver_keeps_reject_and_return_but_a_bystander_gains_nothing(
    holders: tuple[Connection, ModuleType, dict[str, uuid.UUID], uuid.UUID],
) -> None:
    """A role that is a timesheet workflow stage but never held timesheet.approve
    keeps reject and return (not the punch keys); a role holding only
    workflow.instance.action gains nothing."""
    connection, migration, _by_old, bystander = holders
    stage_role, timesheet_id, other_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    dept = f"mig_{uuid.uuid4().hex[:8]}"
    connection.execute(
        text(
            "INSERT INTO role (id, name, description, created_at, updated_at) "
            "VALUES (:id, :name, '', NOW(), NOW())"
        ),
        {"id": stage_role, "name": f"MIGSTAGE_{stage_role.hex[:8]}"},
    )
    connection.execute(
        text(
            "INSERT INTO permission (id, key, action, entity, access, description, "
            "created_at, updated_at) VALUES (gen_random_uuid(), "
            "'workflow.instance.action', 'x', 'hr', 'any', 'old', NOW(), NOW()) "
            "ON CONFLICT (key) DO NOTHING"
        )
    )
    connection.execute(
        text(
            "INSERT INTO role_permission (role_id, permission_id) "
            "SELECT r.id, p.id FROM permission p, (VALUES (CAST(:a AS uuid)), "
            "(CAST(:b AS uuid))) AS r(id) WHERE p.key = 'workflow.instance.action'"
        ),
        {"a": stage_role, "b": bystander},
    )
    connection.execute(
        text("INSERT INTO hr.organisation (id, code, name) VALUES (:id, :id, :id)"),
        {"id": dept},
    )
    connection.execute(
        text(
            "INSERT INTO hr.department (id, name, code, organisation_id, created_at, "
            "updated_at) VALUES (:id, :id, :id, :id, NOW(), NOW())"
        ),
        {"id": dept},
    )
    for template_id, kind in ((timesheet_id, "TIMESHEET"), (other_id, "LEAVE_REQUEST")):
        connection.execute(
            text(
                "INSERT INTO hr.workflow_template (id, department_id, workflow_type, "
                "name, is_active, created_at, updated_at) VALUES (:id, :dept, "
                "CAST(:kind AS workflowtype), 'mig', true, NOW(), NOW())"
            ),
            {"id": template_id, "dept": dept, "kind": kind},
        )
    try:
        connection.execute(
            text(
                "INSERT INTO hr.workflow_step_template (id, workflow_template_id, "
                "step_order, required_role_id, required_scope, is_required, "
                "scope_enforced, purpose, label, created_at, updated_at) VALUES "
                "(gen_random_uuid(), :t, 1, :role, 'DEPARTMENT', true, true, "
                "'APPROVAL', 'Stage', NOW(), NOW())"
            ),
            {"t": timesheet_id, "role": stage_role},
        )
        _run(connection, migration.upgrade)
        assert _held(connection, stage_role) == {
            "workflow.instance.action",
            "timesheet.review.reject",
            "timesheet.review.return",
        }
        assert _held(connection, bystander) == {"workflow.instance.action"}
    finally:
        connection.execute(
            text(
                "DELETE FROM hr.workflow_step_template WHERE workflow_template_id "
                "IN (:a, :b)"
            ),
            {"a": timesheet_id, "b": other_id},
        )
        connection.execute(
            text("DELETE FROM hr.workflow_template WHERE department_id = :d"),
            {"d": dept},
        )
        connection.execute(text("DELETE FROM hr.department WHERE id = :d"), {"d": dept})
        connection.execute(
            text("DELETE FROM hr.organisation WHERE id = :d"), {"d": dept}
        )
        connection.execute(
            text("DELETE FROM role_permission WHERE role_id = :id"), {"id": stage_role}
        )
        connection.execute(text("DELETE FROM role WHERE id = :id"), {"id": stage_role})


def test_a_role_only_on_a_pending_timesheet_instance_keeps_reject_and_return(
    holders: tuple[Connection, ModuleType, dict[str, uuid.UUID], uuid.UUID],
) -> None:
    """A role removed from the template while a timesheet is in flight still
    keeps reject and return; a role only on a finished instance gains nothing."""
    connection, migration, _by_old, _bystander = holders
    live_role, done_role, user_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    template_id, live_id, done_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    dept = f"mig_{uuid.uuid4().hex[:8]}"
    for role_id in (live_role, done_role):
        connection.execute(
            text(
                "INSERT INTO role (id, name, description, created_at, updated_at) "
                "VALUES (:id, :name, '', NOW(), NOW())"
            ),
            {"id": role_id, "name": f"MIGLIVE_{role_id.hex[:8]}"},
        )
    connection.execute(
        text("INSERT INTO hr.organisation (id, code, name) VALUES (:id, :id, :id)"),
        {"id": dept},
    )
    connection.execute(
        text(
            "INSERT INTO hr.department (id, name, code, organisation_id, created_at, "
            "updated_at) VALUES (:id, :id, :id, :id, NOW(), NOW())"
        ),
        {"id": dept},
    )
    connection.execute(
        text(
            "INSERT INTO hr.workflow_template (id, department_id, workflow_type, "
            "name, is_active, created_at, updated_at) VALUES (:id, :dept, "
            "CAST('TIMESHEET' AS workflowtype), 'mig', true, NOW(), NOW())"
        ),
        {"id": template_id, "dept": dept},
    )
    connection.execute(
        text(
            'INSERT INTO "user" (id, email, username, first_name, last_name, '
            "is_active, is_superuser, hashed_password, "
            "email_verification_required, password_setup_pending, "
            "registration_pending, mfa_recovery_hashes, totp_enabled, "
            "known_device_keys, created_at, updated_at) VALUES (:id, :email, "
            ":email, 'M', 'M', true, false, 'x', false, false, false, '[]', "
            "false, '[]', NOW(), NOW())"
        ),
        {"id": user_id, "email": f"mig-{user_id.hex[:8]}@example.test"},
    )
    try:
        for instance_id, status, role_id in (
            (live_id, "PENDING", live_role),
            (done_id, "APPROVED", done_role),
        ):
            connection.execute(
                text(
                    "INSERT INTO hr.workflow_instance (id, workflow_template_id, "
                    "department_id, workflow_type, entity_type, entity_id, "
                    "requested_by_user_id, allow_self_approval, "
                    "require_distinct_approvers, status, current_step_order, "
                    "created_at, updated_at) VALUES (:id, :t, :dept, "
                    "CAST('TIMESHEET' AS workflowtype), 'timesheet', "
                    "gen_random_uuid(), :u, true, false, "
                    "CAST(:status AS workflowstatus), 1, NOW(), NOW())"
                ),
                {
                    "id": instance_id,
                    "t": template_id,
                    "dept": dept,
                    "u": user_id,
                    "status": status,
                },
            )
            connection.execute(
                text(
                    "INSERT INTO hr.workflow_step_instance (id, workflow_instance_id, "
                    "step_order, required_role_id, required_scope, is_required, "
                    "scope_enforced, purpose, label, created_at, updated_at) VALUES "
                    "(gen_random_uuid(), :i, 1, :role, 'DEPARTMENT', true, true, "
                    "'APPROVAL', 'Stage', NOW(), NOW())"
                ),
                {"i": instance_id, "role": role_id},
            )
        _run(connection, migration.upgrade)
        _run(connection, migration.upgrade)
        assert _held(connection, live_role) == {
            "timesheet.review.reject",
            "timesheet.review.return",
        }
        assert _held(connection, done_role) == set()
    finally:
        connection.execute(
            text(
                "DELETE FROM hr.workflow_step_instance WHERE workflow_instance_id "
                "IN (:a, :b)"
            ),
            {"a": live_id, "b": done_id},
        )
        connection.execute(
            text("DELETE FROM hr.workflow_instance WHERE id IN (:a, :b)"),
            {"a": live_id, "b": done_id},
        )
        connection.execute(
            text("DELETE FROM hr.workflow_template WHERE id = :t"), {"t": template_id}
        )
        connection.execute(text("DELETE FROM hr.department WHERE id = :d"), {"d": dept})
        connection.execute(
            text("DELETE FROM hr.organisation WHERE id = :d"), {"d": dept}
        )
        connection.execute(text('DELETE FROM "user" WHERE id = :id'), {"id": user_id})
        for role_id in (live_role, done_role):
            connection.execute(
                text("DELETE FROM role_permission WHERE role_id = :id"),
                {"id": role_id},
            )
            connection.execute(text("DELETE FROM role WHERE id = :id"), {"id": role_id})
