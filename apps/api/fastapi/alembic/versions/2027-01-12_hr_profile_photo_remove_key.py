"""Split profile photo removal out of hr.employment.manage (#3424).

``DELETE /profile-images/org/{user_id}`` was guarded by ``hr.employment.manage``,
the key that also edits employment. Removing someone's photo now needs
``hr.profile_photo.remove`` instead, copied to every role that holds
``hr.employment.manage``, so nobody gains or loses access on deploy and an
organisation can later take the new key off a role without touching employment
editing. Role seeding never adds a key to an existing role, hence this data
migration. One ``MIGRATION_GRANT`` audit row is written per role granted; the
downgrade keeps those rows (audit is append-only). Additive; re-running is harmless.

Revision ID: hrprofilephotoremove20270112
Revises: fkindexescapaviationmet20270112
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "hrprofilephotoremove20270112"
down_revision = "fkindexescapaviationmet20270112"
branch_labels = None
depends_on = None

KEY = "hr.profile_photo.remove"
SOURCE = "hr.employment.manage"


def upgrade() -> None:
    op.execute(
        sa.text(
            """
            INSERT INTO permission (
                id, key, action, entity, access, description, created_at, updated_at
            )
            VALUES (
                CAST(:id AS uuid), :key, 'profile_photo', 'hr', 'remove',
                :description, NOW(), NOW()
            )
            ON CONFLICT (key) DO NOTHING
            """
        ).bindparams(
            id=str(uuid.uuid4()),
            key=KEY,
            description="Remove an unsuitable profile photo of a person you manage in HR",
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
                CROSS JOIN permission AS new_permission
                WHERE held.key = :source AND new_permission.key = :key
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
        ).bindparams(source=SOURCE, key=KEY)
    )


def downgrade() -> None:
    """Remove every grant of the new key, including grants made by hand after the
    upgrade, and write no audit row for the removal."""
    op.execute(
        sa.text(
            """
            DELETE FROM role_permission
            WHERE permission_id IN (SELECT id FROM permission WHERE key = :key)
            """
        ).bindparams(key=KEY)
    )
