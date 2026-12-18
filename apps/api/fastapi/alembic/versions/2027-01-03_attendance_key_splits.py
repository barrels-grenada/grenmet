"""Split clock points and terminal punches out of ``roster.manage`` (#3424).

``roster.manage`` guarded editing rosters, the clock points (NFC tag or QR poster)
and the fingerprint or fob terminal imports. Each of the last two now has its own
key, copied to every role that holds ``roster.manage`` so nobody gains or loses
access on deploy; both checks stay required, so an organisation can narrow a role
by removing the new key. Role seeding never adds a key to an existing role, hence
this data migration. One statement copies the links and writes one
``MIGRATION_GRANT`` audit row per role and key. Additive; re-running is harmless.

Revision ID: attendancekeysplits20270103
Revises: orgpushagents20261217
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "attendancekeysplits20270103"
down_revision = "orgpushagents20261217"
branch_labels = None
depends_on = None

SOURCE = "roster.manage"
# (new key, action, entity, description)
NEW_KEYS = (
    (
        "attendance.sites.manage",
        "manage",
        "attendance.sites",
        "List, create, rotate and deactivate clock points (needs roster.manage too)",
    ),
    (
        "attendance.terminals.manage",
        "manage",
        "attendance.terminals",
        "Map terminal device users, import and reprocess terminal punches (needs roster.manage too)",
    ),
)


def upgrade() -> None:
    for key, action, entity, description in NEW_KEYS:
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
            WITH granted AS (
                INSERT INTO role_permission (role_id, permission_id)
                SELECT DISTINCT role_permission.role_id, new_permission.id
                FROM role_permission
                JOIN permission AS held ON held.id = role_permission.permission_id
                JOIN permission AS new_permission
                    ON new_permission.key = ANY(:keys)
                WHERE held.key = :source
                ON CONFLICT DO NOTHING
                RETURNING role_id, permission_id
            )
            INSERT INTO audit_entry (
                id, entity_type, entity_id, record_type, record_id,
                organisation_id, action, changes, created_at
            )
            SELECT gen_random_uuid(), 'role', CAST(granted.role_id AS text),
                'role_permission', permission.key, NULL, 'MIGRATION_GRANT',
                CAST(
                    json_build_array(
                        json_build_object(
                            'field', 'permission', 'old', NULL,
                            'new', permission.key, 'sensitive', false
                        )
                    ) AS json
                ),
                NOW()
            FROM granted
            JOIN permission ON permission.id = granted.permission_id
            """
        ).bindparams(
            sa.bindparam("source", SOURCE),
            sa.bindparam("keys", [key for key, *_ in NEW_KEYS]),
        )
    )


def downgrade() -> None:
    keys = [key for key, *_ in NEW_KEYS]
    op.execute(
        sa.text(
            """
            DELETE FROM role_permission
            WHERE permission_id IN (SELECT id FROM permission WHERE key = ANY(:keys))
            """
        ).bindparams(sa.bindparam("keys", keys))
    )
    op.execute(
        sa.text(
            """
            DELETE FROM audit_entry
            WHERE action = 'MIGRATION_GRANT' AND record_type = 'role_permission'
                AND record_id = ANY(:keys)
            """
        ).bindparams(sa.bindparam("keys", keys))
    )
