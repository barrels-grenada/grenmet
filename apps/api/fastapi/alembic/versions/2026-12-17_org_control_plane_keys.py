"""Organisations control-plane keys (#3424 B4).

The admin routes for organisations, public sites and API keys checked the superuser
flag. They now check global keys. ``organisations.platform.read`` and
``organisations.sites.manage`` are new; each role that holds
``organisations.platform.manage`` (the console-admin role) gets both, so nobody gains
or loses access on deploy. The other keys already existed. Role seeding never adds a
key to an existing role, hence this data migration. Additive; re-running is harmless.

Revision ID: orgcontrolplanekeys20261217
Revises: hremploymentrostersplits20261217
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "orgcontrolplanekeys20261217"
down_revision = "hremploymentrostersplits20261217"
branch_labels = None
depends_on = None

SOURCE = "organisations.platform.manage"
# (new key, action, description, key whose holders gain it)
NEW_KEYS = (
    (
        "organisations.platform.read",
        "read",
        "See every organisation, its members and apps in the admin console",
        SOURCE,
    ),
    (
        "organisations.sites.manage",
        "manage",
        "Create and edit public sites, including their Turnstile secrets, in the admin console",
        SOURCE,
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
