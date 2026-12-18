"""Read keys for CAP settings and external feeds (#3424).

``cap.settings.manage`` and ``cap.feed.manage`` also guarded reading. Reading now has
its own key, ``cap.settings.read`` and ``cap.feed.read``. Every role that holds the
managing key gets the read key in one statement, and each new grant is audited by
the system, so nobody gains or loses access. Role seeding never adds a key to a role
that already exists, hence this data migration. Additive; re-running is harmless.

Revision ID: capreadkeys20261217
Revises: eregisterstationssending20261217
"""

import json
import uuid

import sqlalchemy as sa

from alembic import op

revision = "capreadkeys20261217"
down_revision = "eregisterstationssending20261217"
branch_labels = None
depends_on = None

# (new key, description, key whose holders gain it)
NEW_KEYS = (
    ("cap.settings.read", "Read CAP sender settings", "cap.settings.manage"),
    ("cap.feed.read", "List external CAP feed sources", "cap.feed.manage"),
)


def upgrade() -> None:
    for key, description, source in NEW_KEYS:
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
                action=key.rsplit(".", 1)[1],
                entity=key.rsplit(".", 1)[0],
                description=description,
            )
        )
        op.execute(
            sa.text(
                """
                WITH inserted AS (
                    INSERT INTO role_permission (role_id, permission_id)
                    SELECT DISTINCT role_permission.role_id, new_permission.id
                    FROM role_permission
                    JOIN permission AS held ON held.id = role_permission.permission_id
                    CROSS JOIN permission AS new_permission
                    WHERE held.key = :source AND new_permission.key = :key
                    ON CONFLICT DO NOTHING
                    RETURNING role_id
                )
                INSERT INTO audit_entry (
                    id, entity_type, entity_id, record_type, record_id,
                    organisation_id, action, changes, created_at
                )
                SELECT gen_random_uuid(), 'role', CAST(inserted.role_id AS text),
                    'role_permission', CAST(inserted.role_id AS text),
                    NULL, 'MIGRATION_GRANT',
                    CAST(:changes AS json), NOW()
                FROM inserted
                """
            ).bindparams(
                sa.bindparam("source", source),
                sa.bindparam("key", key),
                sa.bindparam(
                    "changes",
                    json.dumps(
                        [
                            {
                                "field": "permission",
                                "old": None,
                                "new": key,
                                "sensitive": False,
                            }
                        ]
                    ),
                ),
            )
        )


def downgrade() -> None:
    for key, _description, _source in NEW_KEYS:
        op.execute(
            sa.text(
                """
                DELETE FROM role_permission
                WHERE permission_id IN (SELECT id FROM permission WHERE key = :key)
                """
            ).bindparams(key=key)
        )
