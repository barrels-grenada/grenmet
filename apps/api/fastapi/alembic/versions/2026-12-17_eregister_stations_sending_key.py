"""Give the eRegister station send switch its own key (#4228).

``PUT /eregister/stations/{id}/sending`` turns the queuing of WIS2 and email sends
on approval on or off. It gets ``eregister.stations.sending``, copied only from
holders of ``eregister.stations.manage``. Additive; re-running is harmless.

Revision ID: eregisterstationssending20261217
Revises: forecastreference20261231
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "eregisterstationssending20261217"
down_revision = "forecastreference20261231"
branch_labels = None
depends_on = None

KEY = "eregister.stations.sending"
SOURCE = "eregister.stations.manage"


def upgrade() -> None:
    op.execute(
        sa.text(
            """
            INSERT INTO permission (
                id, key, action, entity, access, description, created_at, updated_at
            )
            VALUES (
                CAST(:id AS uuid), :key, 'sending', 'eregister.stations', 'any',
                :description, NOW(), NOW()
            )
            ON CONFLICT (key) DO NOTHING
            """
        ).bindparams(
            id=str(uuid.uuid4()),
            key=KEY,
            description="Turn the WIS2 and email sends on approval on or off for a station",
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
