"""schedule end permission

Revision ID: woscheduleend20270123
Revises: woassetversion20270123
Create Date: 2027-01-02 01:39:06.769976

"""

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision = "woscheduleend20270123"
down_revision = "woassetversion20270123"
branch_labels = None
depends_on = None


KEY = "workorders.schedules.end"


def upgrade() -> None:
    op.execute(
        sa.text("""
        INSERT INTO permission (id, key, action, entity, access, description, created_at, updated_at)
        VALUES (gen_random_uuid(), :key, 'schedules', 'workorders', 'end',
                'End preventive schedules', NOW(), NOW())
        ON CONFLICT (key) DO NOTHING
    """).bindparams(key=KEY)
    )
    op.execute(
        sa.text("""
        WITH granted AS (
            INSERT INTO role_permission (role_id, permission_id)
            SELECT link.role_id, added.id
            FROM role_permission link
            JOIN permission held ON held.id = link.permission_id
            JOIN permission added ON added.key = :key
            WHERE held.key = 'workorders.schedules.update'
            ON CONFLICT DO NOTHING
            RETURNING role_id
        )
        INSERT INTO audit_entry (id, entity_type, entity_id, record_type, record_id,
                                 action, changes, created_at)
        SELECT gen_random_uuid(), 'role', CAST(role_id AS text), 'role_permission', :key,
               'MIGRATION_GRANT', json_build_array(json_build_object(
                   'field', 'permission', 'old', NULL, 'new', :key, 'sensitive', false
               )), NOW()
        FROM granted
    """).bindparams(key=KEY)
    )


def downgrade() -> None:
    # Audit is append-only. Record the reversal alongside the original grant.
    op.execute(
        sa.text("""
        WITH revoked AS (
            DELETE FROM role_permission
            WHERE permission_id = (SELECT id FROM permission WHERE key = :key)
            RETURNING role_id
        )
        INSERT INTO audit_entry (id, entity_type, entity_id, record_type, record_id,
                                 action, changes, created_at)
        SELECT gen_random_uuid(), 'role', CAST(role_id AS text), 'role_permission', :key,
               'MIGRATION_REVOKE', json_build_array(json_build_object(
                   'field', 'permission', 'old', :key, 'new', NULL, 'sensitive', false
               )), NOW()
        FROM revoked
    """).bindparams(key=KEY)
    )
    op.execute(sa.text("DELETE FROM permission WHERE key = :key").bindparams(key=KEY))
