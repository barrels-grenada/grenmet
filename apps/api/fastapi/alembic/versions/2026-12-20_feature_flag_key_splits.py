"""Split feature flag read, write and delete out of feature_flags.manage (#3424).

``feature_flags.manage`` guarded listing, changing and deleting flags. Each action
now has its own key, copied to every role that holds ``manage``, so nobody gains or
loses access on deploy. The broad key stays declared. Additive; re-running is
harmless.

Revision ID: featureflagkeysplits20261220
Revises: aviationmetamend20261210
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "featureflagkeysplits20261220"
down_revision = "aviationmetamend20261210"
branch_labels = None
depends_on = None

# (new key, action, entity, description, key whose holders gain it)
NEW_KEYS = (
    (
        "feature_flags.flags.read",
        "read",
        "feature_flags",
        "List feature flags, see their audience rules, stale list and change history",
        "feature_flags.manage",
    ),
    (
        "feature_flags.flags.write",
        "write",
        "feature_flags",
        "Create feature flags and change their audience, switch and metadata",
        "feature_flags.manage",
    ),
    (
        "feature_flags.flags.delete",
        "delete",
        "feature_flags",
        "Delete a feature flag",
        "feature_flags.manage",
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
