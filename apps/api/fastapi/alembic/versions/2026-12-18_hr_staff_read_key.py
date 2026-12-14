"""Add the staff read key for hr.barrels.gd (#3790).

``hr.staff.read`` guards the organisation-zone staff list and staff record
(``GET /hr/org/staff``, ``GET /hr/org/staff/{user_id}``). It is copied to every role
that holds ``hr.setup.manage``, who could already read the same list through
``GET /hr/setup/staff``, so nobody gains or loses access on deploy. Role seeding
never adds a key to an existing role, hence this data migration. Additive;
re-running is harmless.

Revision ID: hrstaffread20261218
Revises: hremploymentrostersplits20261217
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "hrstaffread20261218"
down_revision = "hremploymentrostersplits20261217"
branch_labels = None
depends_on = None

KEY = "hr.staff.read"
SOURCE = "hr.setup.manage"


def upgrade() -> None:
    op.execute(
        sa.text(
            """
            INSERT INTO permission (
                id, key, action, entity, access, description, created_at, updated_at
            )
            VALUES (
                CAST(:id AS uuid), :key, 'read', 'hr.staff', 'any',
                :description, NOW(), NOW()
            )
            ON CONFLICT (key) DO NOTHING
            """
        ).bindparams(
            id=str(uuid.uuid4()),
            key=KEY,
            description="View the staff list and staff records of the organisation you administer",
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
