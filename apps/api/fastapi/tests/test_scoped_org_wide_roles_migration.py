"""Rehearse scopedorgwide20270104 (#4255): purely organisation-wide roles go to ALL.

Autocommit connection like ``tests/test_cap_read_keys_migration.py``; the rows are
made through the factories and committed, the migration step runs as alembic does.
"""

import os
import uuid
from collections.abc import Callable
from types import ModuleType

from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import Role, RoleAssignmentScope
from src.config import settings
from src.database import engine
from src.hr.workflow.models import (
    WorkflowInstance,
    WorkflowStatus,
    WorkflowStepInstance,
    WorkflowTemplate,
    WorkflowType,
)
from src.notifications.models import NotificationSetting
from tests.database_target import require_owned_database
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

REVISION = "scopedorgwide20270104"


def _module() -> ModuleType:
    target = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(REVISION)
    assert target is not None
    return target.module


def _run(connection: Connection, step: Callable[[], None]) -> None:
    connection.commit()
    context = MigrationContext.configure(connection)
    with Operations.context(context), context.begin_transaction():
        step()
    connection.commit()


def _scope(connection: Connection, assignment_id: object) -> tuple[str, str | None]:
    row = connection.execute(
        text(
            "SELECT CAST(scope AS text), department_id "
            "FROM user_role_assignment WHERE id = :id"
        ),
        {"id": assignment_id},
    ).one()
    return row[0], row[1]


async def test_scoped_org_wide_roles_become_all_and_the_rest_stay(
    db_async: AsyncSession,
) -> None:
    department = await make_department(db_async, "mig-scope")
    user = await make_user(db_async)
    await make_employee(db_async, user=user, department_id=department.id)
    org_wide, _ = await make_role_with_permission(db_async, "cap.alert.escalate")
    bounded, _ = await make_role_with_permission(db_async, "timesheet.approve")
    mixed, _ = await make_role_with_permission(
        db_async, "cap.alert.read", "leave.request.action"
    )
    notice, _ = await make_role_with_permission(db_async, "notifications.notice.send")
    pending, _ = await make_role_with_permission(db_async, "cap.alert.read")
    audience, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    db_async.add(
        NotificationSetting(
            organisation_id="gaa",
            event_key="mig.audience",
            recipient_roles=[audience.name],
        )
    )
    template = WorkflowTemplate(
        department_id=department.id,
        workflow_type=WorkflowType.LEAVE_REQUEST,
        name="Pending approvals",
    )
    db_async.add(template)
    await db_async.flush()
    instance = WorkflowInstance(
        workflow_template_id=template.id,
        department_id=department.id,
        workflow_type=WorkflowType.LEAVE_REQUEST,
        entity_type="leave_request",
        entity_id=uuid.uuid4(),
        requested_by_user_id=user.id,
        status=WorkflowStatus.PENDING,
        current_step_order=1,
    )
    db_async.add(instance)
    await db_async.flush()
    db_async.add(
        WorkflowStepInstance(
            workflow_instance_id=instance.id, step_order=1, required_role_id=pending.id
        )
    )
    dep = RoleAssignmentScope.DEPARTMENT
    moved = await assign_role(
        db_async, user=user, role=org_wide, scope=dep, department_id=department.id
    )
    moved_self = await assign_role(
        db_async, user=user, role=org_wide, scope=RoleAssignmentScope.SELF
    )
    kept = await assign_role(
        db_async, user=user, role=bounded, scope=dep, department_id=department.id
    )
    kept_mixed = await assign_role(
        db_async, user=user, role=mixed, scope=dep, department_id=department.id
    )
    kept_pending = await assign_role(
        db_async, user=user, role=pending, scope=dep, department_id=department.id
    )
    kept_audience = await assign_role(
        db_async, user=user, role=audience, scope=dep, department_id=department.id
    )
    kept_notice = await assign_role(
        db_async,
        user=user,
        role=notice,
        scope=dep,
        department_id=department.id,
    )
    paused_user = await make_user(db_async)
    paused_employment = await make_employee(
        db_async, user=paused_user, department_id=department.id
    )
    paused = await assign_role(
        db_async,
        user=paused_user,
        role=org_wide,
        scope=dep,
        department_id=department.id,
    )
    await db_async.commit()
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        connection.execute(
            text("UPDATE hr.employment_record SET status = 'INACTIVE' WHERE id = :id"),
            {"id": paused_employment.id},
        )
        _run(connection, _module().upgrade)
        # An assignment paused by the employment gate is not live, so it stays.
        assert _scope(connection, paused.id) == ("DEPARTMENT", department.id)
        assert _scope(connection, moved.id) == ("ALL", None)
        assert _scope(connection, moved_self.id) == ("ALL", None)
        assert _scope(connection, kept.id) == ("DEPARTMENT", department.id)
        assert _scope(connection, kept_mixed.id) == ("DEPARTMENT", department.id)
        # Pending approval roles and saved notification audiences keep their scope.
        assert _scope(connection, kept_pending.id) == ("DEPARTMENT", department.id)
        assert _scope(connection, kept_audience.id) == ("DEPARTMENT", department.id)
        # A role holding a key whose check reads the scope is never widened.
        assert _scope(connection, kept_notice.id) == ("DEPARTMENT", department.id)
        audited = connection.execute(
            text(
                "SELECT action FROM audit_entry WHERE record_type = 'role_assignment' "
                "AND record_id = ANY(:ids)"
            ),
            {"ids": [str(moved.id), str(moved_self.id), str(kept.id)]},
        ).all()
        assert sorted(a[0] for a in audited if a[0] == "MIGRATION_SCOPE") == [
            "MIGRATION_SCOPE",
            "MIGRATION_SCOPE",
        ]
        # A rerun finds nothing left to move and a downgrade changes nothing.
        _run(connection, _module().upgrade)
        _run(connection, _module().downgrade)
        assert _scope(connection, moved.id) == ("ALL", None)
        assert _scope(connection, kept.id) == ("DEPARTMENT", department.id)


async def test_a_department_cap_admin_moves_to_all(db_async: AsyncSession) -> None:
    department = await make_department(db_async, "mig-cap-admin")
    user = await make_user(db_async)
    await make_employee(db_async, user=user, department_id=department.id)
    role = await db_async.scalar(select(Role).where(Role.name == "cap-admin"))
    if role is None:
        role, _ = await make_role_with_permission(
            db_async, "cap.alert.publish", role_name="cap-admin"
        )
    assignment = await assign_role(
        db_async,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )
    # The settings screens save the locked default recipients back, so a saved
    # row names cap-admin; its holders must still be widened.
    db_async.add(
        NotificationSetting(
            organisation_id="gaa",
            event_key="mig.cap-admin-saved",
            recipient_roles=["cap-admin"],
        )
    )
    await db_async.commit()
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        _run(connection, _module().upgrade)
        assert _scope(connection, assignment.id) == ("ALL", None)
