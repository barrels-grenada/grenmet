"""Give eRegister day review its own key (#3424 follow-up).

``POST /eregister/observations/review-day`` marks every SYNOP of a station-day
reviewed at once. It sat on ``eregister.qc`` and must not move to the per-record
``eregister.observations.review`` (held by observers and senders), so it gets
``eregister.days.review``, copied only from holders of ``eregister.qc``.
Additive; re-running is harmless. The old key stays where it is.

Revision ID: eregisterdaysreview20261216
Revises: usermanagesplits20261212
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "eregisterdaysreview20261216"
down_revision = "usermanagesplits20261212"
branch_labels = None
depends_on = None

KEY = "eregister.days.review"
SOURCE = "eregister.qc"


def upgrade() -> None:
    op.execute(
        sa.text(
            """
            INSERT INTO permission (
                id, key, action, entity, access, description, created_at, updated_at
            )
            VALUES (
                CAST(:id AS uuid), :key, 'review', 'eregister.days', 'any',
                :description, NOW(), NOW()
            )
            ON CONFLICT (key) DO NOTHING
            """
        ).bindparams(
            id=str(uuid.uuid4()),
            key=KEY,
            description="Mark every observation of a station day as reviewed at once",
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
