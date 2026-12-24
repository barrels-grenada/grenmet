"""Grant the keys for required training and read and sign (#1890).

Six new actions, one key each. Role seeding never adds a key to an existing role, so
this copies each new key to every role that already holds the key beside it: who
manages staff documents (HR) says which training is needed and puts documents out, who
records training reminds people, and who reads training sees who confirmed a document.
No role gains anything outside the scope its holders already have. One
``MIGRATION_GRANT`` audit row is written per role and key; the downgrade keeps those
rows (audit is append-only). Additive; re-running is harmless.

Revision ID: hrtrainingkeys20270114
Revises: hrtrainingreadsign20270114
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "hrtrainingkeys20270114"
down_revision = "hrtrainingreadsign20270114"
branch_labels = None
depends_on = None

#: new key -> (description, the keys whose holders get it)
KEYS: dict[str, tuple[str, tuple[str, ...]]] = {
    "hr.training_requirements.set": (
        "Say which training a department or position needs and how long it counts",
        ("hr.document.manage",),
    ),
    "hr.training_requirements.remove": (
        "Stop requiring a training of a department or position",
        ("hr.document.manage",),
    ),
    "hr.read_sign.publish": (
        "Put out a document, or a new version of one, that staff must read and confirm",
        ("hr.document.manage",),
    ),
    "hr.read_sign.withdraw": (
        "Withdraw a document that staff were asked to read and confirm",
        ("hr.document.manage",),
    ),
    "hr.read_sign.read": (
        "See who has and has not confirmed a document, within assigned departments",
        ("hr.training.read.department", "hr.training.manage"),
    ),
    "hr.read_sign.remind": (
        "Remind people who have not confirmed a document, within assigned departments",
        ("hr.training.manage",),
    ),
}


def upgrade() -> None:
    for key, (description, sources) in KEYS.items():
        _domain, resource, action = key.split(".")
        op.execute(
            sa.text(
                """
                INSERT INTO permission (
                    id, key, action, entity, access, description,
                    created_at, updated_at
                )
                VALUES (
                    CAST(:id AS uuid), :key, :resource, 'hr', :action,
                    :description, NOW(), NOW()
                )
                ON CONFLICT (key) DO NOTHING
                """
            ).bindparams(
                id=str(uuid.uuid4()),
                key=key,
                resource=resource,
                action=action,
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
                    CROSS JOIN permission AS new_permission
                    WHERE held.key IN :sources AND new_permission.key = :key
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
                sa.bindparam("sources", value=list(sources), expanding=True),
                sa.bindparam("key", value=key),
            )
        )


def downgrade() -> None:
    """Remove every grant of the new keys, including grants made by hand after the
    upgrade, and write no audit row for the removal."""
    op.execute(
        sa.text(
            """
            DELETE FROM role_permission
            WHERE permission_id IN (SELECT id FROM permission WHERE key IN :keys)
            """
        ).bindparams(sa.bindparam("keys", value=list(KEYS), expanding=True))
    )
