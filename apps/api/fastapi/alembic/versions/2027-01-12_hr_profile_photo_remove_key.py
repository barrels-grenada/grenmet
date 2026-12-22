"""Split profile photo removal out of hr.employment.manage (#3424).

``DELETE /profile-images/org/{user_id}`` was guarded by ``hr.employment.manage``,
the key that also edits employment. Removing someone's photo now needs
``hr.profile_photo.remove`` instead, copied to every role that holds
``hr.employment.manage``, so nobody gains or loses access on deploy and an
organisation can later take the new key off a role without touching employment
editing. Role seeding never adds a key to an existing role, hence this data
migration. Additive; re-running is harmless.

Revision ID: hrprofilephotoremove20270112
Revises: opsloghandover20270111
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "hrprofilephotoremove20270112"
down_revision = "opsloghandover20270111"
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
                CAST(:id AS uuid), :key, 'remove', 'hr.profile_photo', 'any',
                :description, NOW(), NOW()
            )
            ON CONFLICT (key) DO NOTHING
            """
        ).bindparams(
            id=str(uuid.uuid4()),
            key=KEY,
            description="Remove an unsuitable profile photo of a person you manage in HR (the photo route no longer asks for hr.employment.manage)",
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
