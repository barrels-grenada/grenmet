"""Split shift types and public holidays out of ``roster.manage`` (#3424).

Both lists are shared by every organisation, and ``roster.manage`` (making rosters)
guarded changing them. Each now has its own key, copied to every role that holds
``roster.manage``, so whoever can change these lists today still can, and nobody else
can. The two department authority roles are left out: their holders always need a
department appointment and the shared lists refuse those, so they could not change them
before either and the keys would promise something the API refuses.

One action does narrow. A department manager can no longer set up sign-in for a
colleague whose custom role holds ``roster.manage``: that colleague now holds keys the
manager lacks. It is refused, and a superuser still can
(``tests/hr/test_roster_shared_catalogue_keys.py``).

Role seeding never adds a key to an existing role, hence this data migration. One
``MIGRATION_GRANT`` audit row is written per role and key; the downgrade keeps those
rows (audit is append-only). Additive; re-running is harmless.

Revision ID: rostersharedkeys20270113
Revises: hrprofilephotoremove20270112
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "rostersharedkeys20270113"
down_revision = "hrprofilephotoremove20270112"
branch_labels = None
depends_on = None

SOURCE = "roster.manage"
# src/auth/delegation.py DEPARTMENT_AUTHORITY_ROLES, as it was on this date.
NEVER_COULD = ("department-manager", "department-assistant-manager")
# (new key, action, access, description)
NEW_KEYS = (
    (
        "roster.shift_types.manage",
        "shift_types",
        "manage",
        "Add, edit and retire the shift types every organisation shares (only as a platform-wide grant)",
    ),
    (
        "roster.holidays.manage",
        "holidays",
        "manage",
        "Add and edit the public holidays every organisation shares (only as a platform-wide grant; seeing the list needs roster.view)",
    ),
    (
        "roster.holidays.remove",
        "holidays",
        "remove",
        "Remove a public holiday every organisation shares (only as a platform-wide grant; seeing the list needs roster.view)",
    ),
)


def upgrade() -> None:
    for key, action, access, description in NEW_KEYS:
        op.execute(
            sa.text(
                """
                INSERT INTO permission (
                    id, key, action, entity, access, description, created_at, updated_at
                )
                VALUES (
                    CAST(:id AS uuid), :key, :action, 'roster', :access,
                    :description, NOW(), NOW()
                )
                ON CONFLICT (key) DO NOTHING
                """
            ).bindparams(
                id=str(uuid.uuid4()),
                key=key,
                action=action,
                access=access,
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
                JOIN role ON role.id = role_permission.role_id
                JOIN permission AS new_permission ON new_permission.key = ANY(:keys)
                WHERE held.key = :source AND role.name <> ALL(:never_could)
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
            sa.bindparam("never_could", list(NEVER_COULD)),
            sa.bindparam("keys", [key for key, *_ in NEW_KEYS]),
        )
    )


def downgrade() -> None:
    """Remove every grant of the new keys, including grants made by hand after the
    upgrade, and write no audit row for the removal."""
    op.execute(
        sa.text(
            """
            DELETE FROM role_permission
            WHERE permission_id IN (SELECT id FROM permission WHERE key = ANY(:keys))
            """
        ).bindparams(sa.bindparam("keys", [key for key, *_ in NEW_KEYS]))
    )
