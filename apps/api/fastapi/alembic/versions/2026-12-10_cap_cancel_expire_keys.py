"""Split CAP cancel and expire out of ``cap.alert.publish`` (#3424).

Cancelling and expiring a published alert were guarded by ``cap.alert.publish``.
They now have their own keys, ``cap.alert.cancel`` and ``cap.alert.expire``.
Role seeding never adds a key to a role that already exists, so this copies every
role link from ``cap.alert.publish`` to both new keys, and every link from
``cap.alert.publish_emergency`` to ``cap.alert.cancel`` (an emergency publish of a
Cancel message withdrew an alert and now needs the cancel key): nobody who could
cancel or expire an alert before the deploy loses that ability. Additive; re-running is
harmless.

Revision ID: capcancelexpire20261210
Revises: userdob20261212
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "capcancelexpire20261210"
down_revision = "userdob20261212"
branch_labels = None
depends_on = None

PUBLISH = "cap.alert.publish"
EMERGENCY = "cap.alert.publish_emergency"
# (key, action, description, keys whose holders gain it)
NEW_KEYS = (
    (
        "cap.alert.cancel",
        "cancel",
        "Cancel a published CAP alert",
        [PUBLISH, EMERGENCY],
    ),
    (
        "cap.alert.expire",
        "expire",
        "Expire a published CAP alert by hand",
        [PUBLISH],
    ),
)


def upgrade() -> None:
    for key, action, description, sources in NEW_KEYS:
        op.execute(
            sa.text(
                """
                INSERT INTO permission (
                    id, key, action, entity, access, description, created_at, updated_at
                )
                VALUES (
                    CAST(:id AS uuid), :key, :action, 'cap.alert', 'any',
                    :description, NOW(), NOW()
                )
                ON CONFLICT (key) DO NOTHING
                """
            ).bindparams(
                id=str(uuid.uuid4()), key=key, action=action, description=description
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
                WHERE held.key = ANY(:sources) AND new_permission.key = :key
                ON CONFLICT DO NOTHING
                """
            ).bindparams(sources=sources, key=key)
        )


def downgrade() -> None:
    for key, _action, _description, _sources in NEW_KEYS:
        op.execute(
            sa.text(
                """
                DELETE FROM role_permission
                WHERE permission_id IN (SELECT id FROM permission WHERE key = :key)
                """
            ).bindparams(key=key)
        )
