"""Rehearse the timesheet approve grant migration (timesheetapprovegrant20270104, #4329).

A role named on a timesheet approval step that can act on workflows gains
timesheet.approve, so approving through the generic route keeps working for it.
Nothing else gains the key and nothing is removed.
"""

import os
import uuid
from collections.abc import AsyncIterator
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
from tests.audit_triggers import audit_trigger_lifted
from tests.database_target import require_owned_database

REVISION = "timesheetapprovegrant20270104"
ACTION = "workflow.instance.action"
KEY = "timesheet.approve"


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


def _role(connection: Connection, *keys: str) -> uuid.UUID:
    role_id = uuid.uuid4()
    connection.execute(
        text(
            "INSERT INTO role (id, name, description, created_at, updated_at) "
            "VALUES (:id, :name, '', NOW(), NOW())"
        ),
        {"id": role_id, "name": f"MIGAPPR_{role_id.hex[:8]}"},
    )
    for key in keys:
        connection.execute(
            text(
                "INSERT INTO permission (id, key, action, entity, access, "
                "description, created_at, updated_at) VALUES (gen_random_uuid(), "
                ":key, 'x', 'hr', 'any', 'old', NOW(), NOW()) "
                "ON CONFLICT (key) DO NOTHING"
            ),
            {"key": key},
        )
        connection.execute(
            text(
                "INSERT INTO role_permission (role_id, permission_id) "
                "SELECT :role_id, id FROM permission WHERE key = :key"
            ),
            {"role_id": role_id, "key": key},
        )
    return role_id


def _step(
    connection: Connection,
    template_id: uuid.UUID,
    role_id: uuid.UUID,
    *,
    required: bool = True,
    purpose: str = "APPROVAL",
) -> None:
    connection.execute(
        text(
            "INSERT INTO hr.workflow_step_template (id, workflow_template_id, "
            "step_order, required_role_id, required_scope, is_required, "
            "scope_enforced, purpose, label, created_at, updated_at) VALUES "
            "(gen_random_uuid(), :t, 1, :role, 'DEPARTMENT', :required, true, "
            ":purpose, 'Stage', NOW(), NOW())"
        ),
        {
            "t": template_id,
            "role": role_id,
            "required": required,
            "purpose": purpose,
        },
    )


@pytest.fixture
async def world(
    db_async: AsyncSession,
) -> AsyncIterator[tuple[Connection, ModuleType, dict[str, uuid.UUID]]]:
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    target = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(REVISION)
    assert target is not None
    dept = f"mig_{uuid.uuid4().hex[:8]}"
    timesheet_id, leave_id = uuid.uuid4(), uuid.uuid4()
    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        connection.execute(
            text("INSERT INTO hr.organisation (id, code, name) VALUES (:id, :id, :id)"),
            {"id": dept},
        )
        connection.execute(
            text(
                "INSERT INTO hr.department (id, name, code, organisation_id, "
                "created_at, updated_at) VALUES (:id, :id, :id, :id, NOW(), NOW())"
            ),
            {"id": dept},
        )
        for template_id, kind in (
            (timesheet_id, "TIMESHEET"),
            (leave_id, "LEAVE_REQUEST"),
        ):
            connection.execute(
                text(
                    "INSERT INTO hr.workflow_template (id, department_id, "
                    "workflow_type, name, is_active, created_at, updated_at) "
                    "VALUES (:id, :dept, CAST(:kind AS workflowtype), 'mig', "
                    "true, NOW(), NOW())"
                ),
                {"id": template_id, "dept": dept, "kind": kind},
            )
        roles = {
            "stage": _role(connection, ACTION),
            "stage_already": _role(connection, ACTION, KEY),
            "stage_no_action": _role(connection),
            "leave_stage": _role(connection, ACTION),
            "bystander": _role(connection, ACTION),
            "recorder": _role(connection, ACTION),
        }
        _step(connection, timesheet_id, roles["stage"])
        _step(connection, timesheet_id, roles["stage_already"])
        _step(connection, timesheet_id, roles["stage_no_action"])
        _step(
            connection,
            timesheet_id,
            roles["recorder"],
            required=False,
            purpose="RECORDING",
        )
        _step(connection, leave_id, roles["leave_stage"])
        try:
            yield connection, target.module, roles
        finally:
            connection.execute(
                text(
                    "DELETE FROM hr.workflow_step_template WHERE "
                    "workflow_template_id IN (:a, :b)"
                ),
                {"a": timesheet_id, "b": leave_id},
            )
            connection.execute(
                text("DELETE FROM hr.workflow_template WHERE department_id = :d"),
                {"d": dept},
            )
            connection.execute(
                text("DELETE FROM hr.department WHERE id = :d"), {"d": dept}
            )
            connection.execute(
                text("DELETE FROM hr.organisation WHERE id = :d"), {"d": dept}
            )
            for role_id in roles.values():
                connection.execute(
                    text("DELETE FROM role_permission WHERE role_id = :id"),
                    {"id": role_id},
                )
                with audit_trigger_lifted(connection):
                    connection.execute(
                        text(
                            "DELETE FROM audit_entry WHERE entity_id = CAST(:id AS text)"
                        ),
                        {"id": role_id},
                    )
                connection.execute(
                    text("DELETE FROM role WHERE id = :id"), {"id": role_id}
                )


def _upgrade(connection: Connection, migration: ModuleType) -> None:
    connection.commit()
    context = MigrationContext.configure(connection)
    with Operations.context(context), context.begin_transaction():
        migration.upgrade()
    connection.commit()


def test_the_revision_follows_the_previous_head() -> None:
    script = ScriptDirectory.from_config(Config("alembic.ini"))
    target = script.get_revision(REVISION)
    assert target is not None
    assert target.down_revision == "loweremailunique20270104"


def test_only_acting_timesheet_stage_roles_gain_the_key(
    world: tuple[Connection, ModuleType, dict[str, uuid.UUID]],
) -> None:
    connection, migration, roles = world
    _upgrade(connection, migration)
    assert _held(connection, roles["stage"]) == {ACTION, KEY}
    assert _held(connection, roles["stage_already"]) == {ACTION, KEY}
    assert _held(connection, roles["stage_no_action"]) == set()
    assert _held(connection, roles["leave_stage"]) == {ACTION}
    assert _held(connection, roles["bystander"]) == {ACTION}
    # The HR recording stage (not required, RECORDING) gains nothing.
    assert _held(connection, roles["recorder"]) == {ACTION}


def test_a_rerun_changes_nothing(
    world: tuple[Connection, ModuleType, dict[str, uuid.UUID]],
) -> None:
    connection, migration, roles = world
    _upgrade(connection, migration)
    _upgrade(connection, migration)
    assert _held(connection, roles["stage"]) == {ACTION, KEY}
    assert _held(connection, roles["bystander"]) == {ACTION}


def test_a_role_only_on_a_pending_instance_gains_the_key_but_a_finished_one_does_not(
    world: tuple[Connection, ModuleType, dict[str, uuid.UUID]],
) -> None:
    """A role removed from the template while a timesheet is in flight keeps
    approving it; a role only on a finished instance gains nothing."""
    connection, migration, roles = world
    row = connection.execute(
        text(
            "SELECT template.id, template.department_id FROM hr.workflow_template "
            "AS template JOIN hr.workflow_step_template AS step "
            "ON step.workflow_template_id = template.id "
            "WHERE step.required_role_id = :role"
        ),
        {"role": roles["stage"]},
    ).one()
    template_id, dept = row[0], row[1]
    live_role = _role(connection, ACTION)
    done_role = _role(connection, ACTION)
    user_id = uuid.uuid4()
    live_id, done_id = uuid.uuid4(), uuid.uuid4()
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
                    "INSERT INTO hr.workflow_step_instance (id, "
                    "workflow_instance_id, step_order, required_role_id, "
                    "required_scope, is_required, scope_enforced, purpose, label, "
                    "created_at, updated_at) VALUES (gen_random_uuid(), :i, 1, "
                    ":role, 'DEPARTMENT', true, true, 'APPROVAL', 'Stage', "
                    "NOW(), NOW())"
                ),
                {"i": instance_id, "role": role_id},
            )
        _upgrade(connection, migration)
        _upgrade(connection, migration)
        assert _held(connection, live_role) == {ACTION, KEY}
        assert _held(connection, done_role) == {ACTION}
    finally:
        connection.execute(
            text(
                "DELETE FROM hr.workflow_step_instance WHERE "
                "workflow_instance_id IN (:a, :b)"
            ),
            {"a": live_id, "b": done_id},
        )
        connection.execute(
            text("DELETE FROM hr.workflow_instance WHERE id IN (:a, :b)"),
            {"a": live_id, "b": done_id},
        )
        connection.execute(text('DELETE FROM "user" WHERE id = :id'), {"id": user_id})
        for role_id in (live_role, done_role):
            connection.execute(
                text("DELETE FROM role_permission WHERE role_id = :id"),
                {"id": role_id},
            )
            with audit_trigger_lifted(connection):
                connection.execute(
                    text("DELETE FROM audit_entry WHERE entity_id = CAST(:id AS text)"),
                    {"id": role_id},
                )
            connection.execute(text("DELETE FROM role WHERE id = :id"), {"id": role_id})
