"""Split timesheet reject and return and phone punch approve and reject (#3424, D5).

``timesheet.approve`` guarded approving, rejecting and returning a timesheet and
approving or rejecting a phone clock punch. Each action now has its own key,
copied to every role that holds ``timesheet.approve``, so nobody gains or loses
access on deploy. The broad key stays declared (it still approves timesheets).
Additive; re-running is harmless.

Revision ID: timesheetreviewsplits20261224
Revises: stepupaction20261231
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "timesheetreviewsplits20261224"
down_revision = "stepupaction20261231"
branch_labels = None
depends_on = None

# (new key, action, entity, description, key whose holders gain it)
NEW_KEYS = (
    (
        "timesheet.review.reject",
        "reject",
        "timesheet.review",
        "Reject a timesheet at its approval stage",
        "timesheet.approve",
    ),
    (
        "timesheet.review.return",
        "return",
        "timesheet.review",
        "Return a timesheet to its author for changes",
        "timesheet.approve",
    ),
    (
        "attendance.punches.approve",
        "approve",
        "attendance.punches",
        "Approve a pending phone clock punch",
        "timesheet.approve",
    ),
    (
        "attendance.punches.reject",
        "reject",
        "attendance.punches",
        "Reject a pending phone clock punch",
        "timesheet.approve",
    ),
)


def upgrade() -> None:
    for key, action, entity, description, source in NEW_KEYS:
        op.execute(
            sa.text(
                """
                INSERT INTO permission (
                    id, key, action, entity, access, description, created_at, updated_at
                )
                VALUES (
                    CAST(:id AS uuid), :key, :action, :entity, 'any',
                    :description, NOW(), NOW()
                )
                ON CONFLICT (key) DO NOTHING
                """
            ).bindparams(
                id=str(uuid.uuid4()),
                key=key,
                action=action,
                entity=entity,
                description=description,
            )
        )
        op.execute(
            sa.text(
                """
                INSERT INTO role_permission (role_id, permission_id)
                SELECT DISTINCT role_permission.role_id, new_permission.id
                FROM role_permission
                JOIN permission AS held ON held.id = role_permission.permission_id
                CROSS JOIN permission AS new_permission
                WHERE held.key = :source AND new_permission.key = :key
                ON CONFLICT DO NOTHING
                """
            ).bindparams(source=source, key=key)
        )


def downgrade() -> None:
    for key, _action, _entity, _description, _source in NEW_KEYS:
        op.execute(
            sa.text(
                """
                DELETE FROM role_permission
                WHERE permission_id IN (SELECT id FROM permission WHERE key = :key)
                """
            ).bindparams(key=key)
        )
