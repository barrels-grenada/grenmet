"""Split more CAP actions out of broad keys (#3424).

Each new key is copied to every role that holds the key the action sat under, so
nobody gains or loses access on deploy. Role seeding never adds a key to a role
that already exists, hence this data migration. Additive; re-running is harmless.

- ``cap.alert.approve``    -> ``cap.alert.review``
- ``cap.alert.create``     -> ``cap.alert.import``, ``cap.alert.escalate``
- ``cap.settings.manage``  -> ``cap.areas.manage``
- ``cap.integrations.manage`` -> ``cap.integrations.read``, ``cap.webhooks.manage``
- ``cap.feed.manage``      -> ``cap.feed.delete``

Revision ID: capactionsplits20261211
Revises: capcancelexpire20261210
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "capactionsplits20261211"
down_revision = "capcancelexpire20261210"
branch_labels = None
depends_on = None

# (new key, action, description, key whose holders gain it)
NEW_KEYS = (
    (
        "cap.alert.review",
        "review",
        "Record a review of a CAP alert",
        "cap.alert.approve",
    ),
    (
        "cap.alert.import",
        "import",
        "Import a CAP alert from XML or a URL",
        "cap.alert.create",
    ),
    (
        "cap.alert.escalate",
        "escalate",
        "Raise a saved GMS alert revision to a CAP warning draft",
        "cap.alert.create",
    ),
    (
        "cap.areas.manage",
        "manage",
        "Manage the saved CAP predefined areas",
        "cap.settings.manage",
    ),
    (
        "cap.integrations.read",
        "read",
        "Read the CAP integrations status page",
        "cap.integrations.manage",
    ),
    (
        "cap.webhooks.manage",
        "manage",
        "Register, change and disable CAP webhooks",
        "cap.integrations.manage",
    ),
    (
        "cap.feed.delete",
        "delete",
        "Delete an external CAP feed source",
        "cap.feed.manage",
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
