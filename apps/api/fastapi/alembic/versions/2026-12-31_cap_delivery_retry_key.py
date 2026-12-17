"""CAP: the key to retry a failed delivery channel (#907).

Additive: one permission key. Only the ``cap-admin`` default role gets it on deploy;
nobody else gains access. Re-running is harmless.

Revision ID: capdeliveryretry20261231
Revises: forecastreference20261231
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "capdeliveryretry20261231"
down_revision = "forecastreference20261231"
branch_labels = None
depends_on = None

KEY = "cap.delivery.retry"
DESCRIPTION = "Retry a failed delivery channel of a published CAP warning"
ROLE = "cap-admin"


def upgrade() -> None:
    op.execute(
        sa.text(
            """
            INSERT INTO permission (
                id, key, action, entity, access, description, created_at, updated_at
            )
            VALUES (
                CAST(:id AS uuid), :key, 'retry', 'cap.delivery', 'any',
                :description, NOW(), NOW()
            )
            ON CONFLICT (key) DO NOTHING
            """
        ).bindparams(id=str(uuid.uuid4()), key=KEY, description=DESCRIPTION)
    )
    op.execute(
        sa.text(
            """
            INSERT INTO role_permission (role_id, permission_id)
            SELECT role.id, permission.id
            FROM role
            CROSS JOIN permission
            WHERE role.name = :role AND permission.key = :key
            ON CONFLICT DO NOTHING
            """
        ).bindparams(role=ROLE, key=KEY)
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
    op.execute(sa.text("DELETE FROM permission WHERE key = :key").bindparams(key=KEY))
