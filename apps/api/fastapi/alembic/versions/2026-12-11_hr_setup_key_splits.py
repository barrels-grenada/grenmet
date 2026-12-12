"""Split HR setup actions out of ``hr.setup.manage`` and add the role read key (#3424).

Offboarding, registration approval and the GMS catalogue import were guarded by
``hr.setup.manage``. Each now has its own key, copied to every role that holds
``hr.setup.manage``, so nobody gains or loses access on deploy. ``auth.roles.read``
(the organisation-zone list of assignable roles) is copied to every role that
holds ``user.manage``, who may already list the same roles through
``GET /auth/roles``. Role seeding never adds a key to an existing role, hence this
data migration. Additive; re-running is harmless.

Revision ID: hrsetupsplits20261211
Revises: billingapppremium20261213
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "hrsetupsplits20261211"
down_revision = "billingapppremium20261213"
branch_labels = None
depends_on = None

# (new key, action, description, key whose holders gain it)
NEW_KEYS = (
    (
        "hr.staff.offboard",
        "offboard",
        "Offboard a staff member in the organisation you administer",
        "hr.setup.manage",
    ),
    (
        "hr.staff.approve_registration",
        "approve_registration",
        "Approve a verified staff registration in the organisation you administer",
        "hr.setup.manage",
    ),
    (
        "hr.catalogue.apply",
        "apply",
        "Import the missing GMS reference data for a department",
        "hr.setup.manage",
    ),
    (
        "auth.roles.read",
        "read",
        "List the roles you may assign in the organisation you administer",
        "user.manage",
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
