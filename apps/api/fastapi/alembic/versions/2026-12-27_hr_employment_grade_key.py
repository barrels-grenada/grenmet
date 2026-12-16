"""Add the grade-change key split from hr.setup.manage (#4134).

``hr.employment.grade`` guards a same-department grade change through
``PUT /hr/setup/staff/{user_id}``. It is copied to every role that holds
``hr.setup.manage``, who could already make that change, so nobody gains or loses
access on deploy. Role seeding
never adds a key to an existing role, hence this data migration. Additive;
re-running is harmless.

Revision ID: hremploymentgrade20261227
Revises: capwebhookrotation20261224
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "hremploymentgrade20261227"
down_revision = "capwebhookrotation20261224"
branch_labels = None
depends_on = None

KEY = "hr.employment.grade"
SOURCE = "hr.setup.manage"


def upgrade() -> None:
    op.execute(
        sa.text(
            """
            INSERT INTO permission (
                id, key, action, entity, access, description, created_at, updated_at
            )
            VALUES (
                CAST(:id AS uuid), :key, 'grade', 'hr.employment', 'any',
                :description, NOW(), NOW()
            )
            ON CONFLICT (key) DO NOTHING
            """
        ).bindparams(
            id=str(uuid.uuid4()),
            key=KEY,
            description="Change a staff member's grade within their department in the organisation you administer (a move to another department needs hr.employment.transfer)",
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
        ).bindparams(source=SOURCE, key=KEY)
    )


def downgrade() -> None:
    op.execute(
        sa.text(
            """
            DELETE FROM role_permission
            WHERE permission_id IN (SELECT id FROM permission WHERE key = :key)
            """
        ).bindparams(key=KEY)
    )
