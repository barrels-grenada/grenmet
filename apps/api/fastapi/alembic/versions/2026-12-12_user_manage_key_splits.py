"""Split account administration out of ``user.manage`` (#3424, D2).

Account creation, deactivation, role grants, sign-in setup links and HR department
setup were all guarded by ``user.manage``. Each now has its own key, copied to every
role that holds ``user.manage``, so nobody gains or loses access on deploy.
``user.manage`` itself is kept (listing and correcting staff accounts in scope).
Role seeding never adds a key to an existing role, hence this data migration.
Additive; re-running is harmless.

Revision ID: usermanagesplits20261212
Revises: eregistersplits20261212
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "usermanagesplits20261212"
down_revision = "eregistersplits20261212"
branch_labels = None
depends_on = None

SOURCE = "user.manage"
# (new key, action, description, key whose holders gain it)
NEW_KEYS = (
    (
        "user.accounts.create",
        "create",
        "Create an account for a person (with Add staff, in the organisation you administer); global account creation stays superuser-only",
        SOURCE,
    ),
    (
        "user.accounts.deactivate",
        "deactivate",
        "Deactivate an account; still superuser-only until an organisation route uses it",
        SOURCE,
    ),
    (
        "user.roles.assign",
        "assign",
        "Grant and revoke ordinary staff roles in your scope, never above your own access",
        SOURCE,
    ),
    (
        "user.sign_in_setup.issue",
        "issue",
        "Issue or cancel a one-use sign-in setup link for an account in your scope (needs a two-step session)",
        SOURCE,
    ),
    (
        "hr.departments.manage",
        "manage",
        "Create and rename departments in the organisation you administer",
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
