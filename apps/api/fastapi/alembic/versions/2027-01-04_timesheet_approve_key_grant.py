"""Grant timesheet.approve to the roles that approve timesheet workflow steps (#4329).

Approving a timesheet through the generic workflow route now needs
``timesheet.approve``, as the timesheet route always did. Before, a role named on a
required timesheet approval step (a step of an active template or of a pending
instance; recording and review-only stages are left out) that held ``workflow.instance.action`` but not ``timesheet.approve`` could approve
there. This copies the key to exactly those roles so nobody loses access on deploy.
Additive: it never removes a grant, and re-running is harmless. One
``MIGRATION_GRANT`` audit row is written per role.

Revision ID: timesheetapprovegrant20270104
Revises: aviationmetsettings20261225
"""

import sqlalchemy as sa

from alembic import op

revision = "timesheetapprovegrant20270104"
down_revision = "aviationmetsettings20261225"
branch_labels = None
depends_on = None

KEY = "timesheet.approve"


def upgrade() -> None:
    op.execute(
        sa.text(
            """
            WITH step_roles AS (
                SELECT step.required_role_id AS role_id
                FROM hr.workflow_step_template AS step
                JOIN hr.workflow_template AS template
                    ON template.id = step.workflow_template_id
                WHERE template.workflow_type::text = 'TIMESHEET'
                    AND template.is_active
                    AND step.is_required
                    AND step.purpose = 'APPROVAL'
                    AND step.required_role_id IS NOT NULL
                UNION
                SELECT step.required_role_id
                FROM hr.workflow_step_instance AS step
                JOIN hr.workflow_instance AS instance
                    ON instance.id = step.workflow_instance_id
                WHERE instance.workflow_type::text = 'TIMESHEET'
                    AND instance.entity_type = 'timesheet'
                    AND step.is_required
                    AND step.purpose = 'APPROVAL'
                    AND instance.status::text = 'PENDING'
                    AND step.required_role_id IS NOT NULL
            ),
            granted AS (
                INSERT INTO role_permission (role_id, permission_id)
                SELECT DISTINCT step_roles.role_id, target.id
                FROM step_roles
                JOIN role_permission AS acts ON acts.role_id = step_roles.role_id
                JOIN permission AS acting ON acting.id = acts.permission_id
                    AND acting.key = 'workflow.instance.action'
                JOIN permission AS target ON target.key = :key
                ON CONFLICT DO NOTHING
                RETURNING role_id, permission_id
            )
            INSERT INTO audit_entry (
                id, entity_type, entity_id, record_type, record_id,
                organisation_id, action, changes, created_at
            )
            SELECT gen_random_uuid(), 'role', CAST(granted.role_id AS text),
                'role_permission', permission.key, NULL, 'MIGRATION_GRANT',
                CAST(
                    json_build_array(
                        json_build_object(
                            'field', 'permission', 'old', NULL,
                            'new', permission.key, 'sensitive', false
                        )
                    ) AS json
                ),
                NOW()
            FROM granted
            JOIN permission ON permission.id = granted.permission_id
            """
        ).bindparams(sa.bindparam("key", KEY))
    )


def downgrade() -> None:
    # Grants are additive and cannot be told apart from an administrator's own
    # grant of the same key; nothing is removed.
    pass
