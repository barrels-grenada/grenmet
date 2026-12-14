"""Split employment transfer/end and roster publish/close out of their broad keys (#3424, D3, D4).

``hr.employment.manage`` guarded editing, transferring and ending employment;
``roster.manage`` guarded every roster action including publishing and closing a
period. Each action now has its own key, copied to every role that holds the broad
key, so nobody gains or loses access on deploy. The broad keys stay. Role seeding
never adds a key to an existing role, hence this data migration. Additive;
re-running is harmless.

Revision ID: hremploymentrostersplits20261217
Revises: eregisterdaysreview20261216
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "hremploymentrostersplits20261217"
down_revision = "eregisterdaysreview20261216"
branch_labels = None
depends_on = None

# (new key, action, entity, description, key whose holders gain it)
NEW_KEYS = (
    (
        "hr.employment.transfer",
        "transfer",
        "hr.employment",
        "Move a person to another department (ends their roles there; needs hr.employment.manage too)",
        "hr.employment.manage",
    ),
    (
        "hr.employment.end",
        "end",
        "hr.employment",
        "End or pause employment: set, move or clear an end date, or change the status (needs hr.employment.manage too)",
        "hr.employment.manage",
    ),
    (
        "roster.period.publish",
        "publish",
        "roster.period",
        "Publish a draft roster period to staff",
        "roster.manage",
    ),
    (
        "roster.period.close",
        "close",
        "roster.period",
        "Close a published roster period",
        "roster.manage",
    ),
)


def upgrade() -> None:
    for key, action, entity, description, source in NEW_KEYS:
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
    for key, _action, _entity, _description, _source in NEW_KEYS:
        op.execute(
            sa.text(
                """
                DELETE FROM role_permission
                WHERE permission_id IN (SELECT id FROM permission WHERE key = :key)
                """
            ).bindparams(key=key)
        )
