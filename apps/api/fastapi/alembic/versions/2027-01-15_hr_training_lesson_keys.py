"""Grant the keys for lessons and their levels (#1890).

Four new actions, one key each. Role seeding never adds a key to an existing role, so
this copies them to every role that already records training (``hr.training.manage``):
HR and department managers. No role gains anything outside the scope its holders already
have. One ``MIGRATION_GRANT`` audit row is written per role and key; the downgrade keeps
those rows (audit is append-only). Additive; re-running is harmless.

Revision ID: hrtraininglessonkeys20270115
Revises: hrtraininglessons20270115
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "hrtraininglessonkeys20270115"
down_revision = "hrtraininglessons20270115"
branch_labels = None
depends_on = None

#: new key -> (description, the keys whose holders get it)
KEYS: dict[str, tuple[str, tuple[str, ...]]] = {
    "hr.training_course.set": (
        "Set the lessons of a department and the paths of people through them",
        ("hr.training.manage",),
    ),
    "hr.training_course.remove": (
        "End a lesson or a path of a department",
        ("hr.training.manage",),
    ),
    "hr.training_levels.record": (
        "Record how far somebody came in a lesson, and who may teach it",
        ("hr.training.manage",),
    ),
    "hr.training_levels.withdraw": (
        "Withdraw a wrongly recorded lesson level",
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
    """Remove the lesson grants only if they match the upgrade's audit rows."""
    bind = op.get_bind()
    # Keep grant edits from slipping in between the check and the delete.
    bind.execute(sa.text("LOCK TABLE role_permission IN SHARE ROW EXCLUSIVE MODE"))
    keys = sa.bindparam("keys", value=list(KEYS), expanding=True)
    current = set(
        bind.execute(
            sa.text(
                """
                SELECT CAST(role_permission.role_id AS text), permission.key
                FROM role_permission
                JOIN permission ON permission.id = role_permission.permission_id
                WHERE permission.key IN :keys
                """
            ).bindparams(keys)
        ).tuples()
    )
    granted = set(
        bind.execute(
            sa.text(
                """
                SELECT entity_id, record_id
                FROM audit_entry
                WHERE entity_type = 'role' AND record_type = 'role_permission'
                    AND action = 'MIGRATION_GRANT' AND record_id IN :keys
                """
            ).bindparams(keys)
        ).tuples()
    )
    if current != granted:
        changed = len(current ^ granted)
        raise RuntimeError(
            f"Downgrade refused. Lesson permission grants differ from the upgrade ({changed})."
        )
    op.execute(
        sa.text(
            """
            DELETE FROM role_permission
            WHERE permission_id IN (SELECT id FROM permission WHERE key IN :keys)
            """
        ).bindparams(keys)
    )
