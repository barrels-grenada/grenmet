"""Widen scoped assignments of purely organisation-wide roles to ALL scope (#4255).

Department- and self-scoped assignments no longer satisfy an organisation-wide
permission key. A role that holds no scope-bounded key is organisation-wide by
nature, so a DEPARTMENT or SELF assignment of it only ever worked because the old
check ignored scope. Setting such a live assignment to ALL in the same organisation
keeps today's effective access: nobody gains or loses anything on deploy. One
statement updates the rows and writes one ``MIGRATION_SCOPE`` audit row each.
Roles named in a notification audience (an event's default roles or a saved
``recipient_roles``) and roles on pending workflow step instances are skipped too.
Delegated assignments, ended or employment-paused ones, department-authority roles,
workflow approval roles and roles with no permission are left alone, and so is any
role holding a key whose check reads the assignment scope. The
key list below is the ``SCOPE_BOUNDED_KEYS`` list as of this revision. Downgrade is
a no-op: the previous scope is in the audit row and a narrower scope would only
remove access.

Revision ID: scopedorgwide20270104
Revises: timesheetapprovegrant20270104
"""

from datetime import datetime
from zoneinfo import ZoneInfo

import sqlalchemy as sa

from alembic import op

revision = "scopedorgwide20270104"
down_revision = "timesheetapprovegrant20270104"
branch_labels = None
depends_on = None

# Keys whose checks read the assignment scope without being bounded (see
# ``permissions.SCOPE_READING_KEYS``); roles holding one are left alone.
# Roles named as an event's default notification audience as of this revision,
# except cap-admin: its holders must keep CAP access, and its wider audience reads
# only what the alerts already tell it.
DEFAULT_AUDIENCE_ROLES = ("hr-admin", "management", "stores-approver")
AUTHORITY_ROLES = ("department-manager", "department-assistant-manager")
SCOPE_READING_KEYS = (
    "auth.roles.read",
    "notifications.manage",
    "notifications.notice.send",
)
SCOPE_BOUNDED_KEYS = (
    "absentee.report.create",
    "absentee.report.read.department",
    "app.account.access",
    "attendance.punches.approve",
    "attendance.punches.reject",
    "attendance.sites.manage",
    "attendance.terminals.manage",
    "calendar.event.create",
    "calendar.manage",
    "calendar.view",
    "hr.approval_policy.weaken",
    "hr.catalogue.apply",
    "hr.departments.manage",
    "hr.document.create",
    "hr.document.manage",
    "hr.document.read.department",
    "hr.employment.end",
    "hr.employment.grade",
    "hr.employment.manage",
    "hr.employment.transfer",
    "hr.payroll.approve",
    "hr.payroll.export",
    "hr.payroll.prepare",
    "hr.payroll.rates.manage",
    "hr.payroll.read.amounts",
    "hr.payroll.read.department",
    "hr.payroll.read.self",
    "hr.payroll.tables.confirm",
    "hr.setup.manage",
    "hr.staff.approve_registration",
    "hr.staff.offboard",
    "hr.staff.read",
    "hr.training.manage",
    "hr.training.read.department",
    "leave.request.action",
    "leave.request.create.self",
    "parking.permit.create",
    "parking.permit.issue",
    "parking.permit.read.department",
    "roster.import",
    "roster.manage",
    "roster.period.close",
    "roster.period.publish",
    "roster.rules.manage",
    "roster.view",
    "shift_swap.request.action",
    "shift_swap.request.create.self",
    "status.report.create",
    "status.report.read",
    "stores.approve",
    "stores.manage",
    "stores.request",
    "timesheet.approve",
    "timesheet.read.department",
    "timesheet.review.reject",
    "timesheet.review.return",
    "timesheet.submit.proxy",
    "timesheet.submit.self",
    "user.accounts.create",
    "user.accounts.deactivate",
    "user.manage",
    "user.roles.assign",
    "user.sign_in_setup.issue",
    "workflow.instance.action",
    "workflow.instance.view",
    "workflow.template.manage",
    "workflow.template.view",
)


def upgrade() -> None:
    op.execute(
        sa.text(
            """
            WITH target AS (
                SELECT a.id, a.user_id, a.organisation_id,
                    CAST(a.scope AS text) AS old_scope,
                    a.department_id AS old_department
                FROM user_role_assignment AS a
                WHERE a.scope IN ('DEPARTMENT', 'SELF')
                    AND a.authority_assignment_id IS NULL
                    AND a.effective_from <= timezone('UTC', now())
                    AND (a.effective_to IS NULL OR a.effective_to > timezone('UTC', now()))
                    AND EXISTS (
                        SELECT 1 FROM "user" AS holder
                        WHERE holder.id = a.user_id AND holder.is_active
                    )
                    AND (
                        NOT EXISTS (
                            SELECT 1 FROM hr.employment_record AS e
                            WHERE e.user_id = a.user_id
                                AND e.organisation_id = a.organisation_id
                        )
                        OR EXISTS (
                            SELECT 1 FROM hr.employment_record AS e
                            WHERE e.user_id = a.user_id
                                AND e.organisation_id = a.organisation_id
                                AND e.status = 'ACTIVE'
                                AND (e.end_date IS NULL OR e.end_date >= :today)
                        )
                    )
                    AND NOT EXISTS (
                        SELECT 1 FROM role AS r
                        WHERE r.id = a.role_id AND r.name = ANY(:authority_roles)
                    )
                    AND NOT EXISTS (
                        SELECT 1 FROM hr.workflow_step_template AS w
                        WHERE w.required_role_id = a.role_id
                    )
                    AND NOT EXISTS (
                        SELECT 1 FROM hr.workflow_step_instance AS wi
                        WHERE wi.required_role_id = a.role_id
                            AND wi.action IS NULL
                    )
                    AND NOT EXISTS (
                        SELECT 1 FROM role AS r
                        WHERE r.id = a.role_id
                            -- cap-admin stays widenable even when a saved
                            -- setting names it (the settings screens save the
                            -- locked default recipients back).
                            AND r.name <> 'cap-admin'
                            AND (
                                r.name = ANY(:default_audience_roles)
                                OR EXISTS (
                                    SELECT 1 FROM notification_setting AS ns
                                    WHERE CAST(ns.recipient_roles AS jsonb)
                                        @> to_jsonb(r.name)
                                )
                            )
                    )
                    AND EXISTS (
                        SELECT 1 FROM role_permission AS rp
                        WHERE rp.role_id = a.role_id
                    )
                    AND NOT EXISTS (
                        SELECT 1 FROM role_permission AS rp
                        JOIN permission AS p ON p.id = rp.permission_id
                        WHERE rp.role_id = a.role_id AND (p.key = ANY(:keys) OR p.key = ANY(:reading))
                    )
            ),
            updated AS (
                UPDATE user_role_assignment AS a
                SET scope = 'ALL', department_id = NULL,
                    updated_at = timezone('UTC', now())
                FROM target
                WHERE a.id = target.id
                RETURNING a.id
            )
            INSERT INTO audit_entry (
                id, entity_type, entity_id, record_type, record_id,
                organisation_id, action, changes, created_at
            )
            SELECT gen_random_uuid(), 'employee', CAST(target.user_id AS text),
                'role_assignment', CAST(target.id AS text),
                target.organisation_id, 'MIGRATION_SCOPE',
                CAST(
                    json_build_array(
                        json_build_object(
                            'field', 'scope', 'old', target.old_scope,
                            'new', 'ALL', 'sensitive', false
                        ),
                        json_build_object(
                            'field', 'department_id', 'old', target.old_department,
                            'new', NULL, 'sensitive', false
                        )
                    ) AS json
                ),
                timezone('UTC', now())
            FROM target
            JOIN updated ON updated.id = target.id
            """
        ).bindparams(
            sa.bindparam("keys", list(SCOPE_BOUNDED_KEYS)),
            sa.bindparam("reading", list(SCOPE_READING_KEYS)),
            sa.bindparam("authority_roles", list(AUTHORITY_ROLES)),
            sa.bindparam("default_audience_roles", list(DEFAULT_AUDIENCE_ROLES)),
            sa.bindparam("today", datetime.now(ZoneInfo("America/Grenada")).date()),
        )
    )


def downgrade() -> None:
    """No-op: the earlier scope is kept in the MIGRATION_SCOPE audit rows."""
