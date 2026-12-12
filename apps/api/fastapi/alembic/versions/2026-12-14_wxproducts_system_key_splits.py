"""Split merge and close out of ``wxproducts.systems.manage`` (#3424).

Each new key is copied to every role that holds ``wxproducts.systems.manage``, so
nobody gains or loses access on deploy. Role seeding never adds a key to a role that
already exists, hence this data migration. Additive; re-running is harmless.

- ``wxproducts.systems.manage`` -> ``wxproducts.systems.merge``, ``wxproducts.systems.close``

Revision ID: wxsystemsplits20261214
Revises: termsaccept20261210
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "wxsystemsplits20261214"
down_revision = "termsaccept20261210"
branch_labels = None
depends_on = None

# (new key, action, description, key whose holders gain it)
NEW_KEYS = (
    (
        "wxproducts.systems.merge",
        "merge",
        "Merge a tracked tropical system into another",
        "wxproducts.systems.manage",
    ),
    (
        "wxproducts.systems.close",
        "close",
        "Close or reopen a tracked tropical system",
        "wxproducts.systems.manage",
    ),
)


def upgrade() -> None:
    for key, action, description, source in NEW_KEYS:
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
                entity=key.rsplit(".", 1)[0],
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
    for key, _action, _description, _source in NEW_KEYS:
        op.execute(
            sa.text(
                """
                DELETE FROM role_permission
                WHERE permission_id IN (SELECT id FROM permission WHERE key = :key)
                """
            ).bindparams(key=key)
        )
