"""Split CAP hazard-profile approval into ``cap.library.approve`` (#3424).

Approving a hazard library version required both ``cap.library.manage`` and
``cap.alert.approve``. It now has its own key. Role seeding never adds a key to a
role that already exists, so this grants ``cap.library.approve`` to every role that
holds both old keys: exactly the roles that could approve before, so nobody gains
or loses the ability. Additive; re-running is harmless.

Revision ID: caplibraryapprove20270107
Revises: memberreadgrants20270106
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "caplibraryapprove20270107"
down_revision = "memberreadgrants20270106"
branch_labels = None
depends_on = None

KEY = "cap.library.approve"


def upgrade() -> None:
    op.execute(
        sa.text(
            """
            INSERT INTO permission (
                id, key, action, entity, access, description, created_at, updated_at
            )
            VALUES (
                CAST(:id AS uuid), :key, 'approve', 'cap.library', 'any',
                'Approve a hazard library version written by someone else',
                NOW(), NOW()
            )
            ON CONFLICT (key) DO NOTHING
            """
        ).bindparams(id=str(uuid.uuid4()), key=KEY)
    )
    op.execute(
        sa.text(
            """
            INSERT INTO role_permission (role_id, permission_id)
            SELECT DISTINCT manage_link.role_id, new_permission.id
            FROM role_permission AS manage_link
            JOIN permission AS manage ON manage.id = manage_link.permission_id
            JOIN role_permission AS approve_link
                ON approve_link.role_id = manage_link.role_id
            JOIN permission AS approve ON approve.id = approve_link.permission_id
            CROSS JOIN permission AS new_permission
            WHERE manage.key = 'cap.library.manage'
              AND approve.key = 'cap.alert.approve'
              AND new_permission.key = :key
            ON CONFLICT DO NOTHING
            """
        ).bindparams(key=KEY)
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
