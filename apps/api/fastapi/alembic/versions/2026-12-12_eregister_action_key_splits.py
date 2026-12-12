"""Split eRegister actions out of broad keys (#3424, B3-B5).

Each new key is copied to every role that holds a key the action sat under, so
nobody gains or loses access on deploy. Role seeding never adds a key to a role
that already exists, hence this data migration. Additive; re-running is harmless.
The old keys stay where they are.

- ``eregister.qc``   -> ``eregister.bufr.override``, ``eregister.stations.manage``
- ``eregister.observe``, ``.qc`` or ``.send`` (any of them admitted these) ->
  ``eregister.observations.accept``, ``.reject``, ``.reopen``, ``.review``,
  ``.correct``
- ``eregister.send`` -> ``eregister.observations.email``, ``.publish``

Revision ID: eregistersplits20261212
Revises: eventsstaffcancel20261212
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "eregistersplits20261212"
down_revision = "eventsstaffcancel20261212"
branch_labels = None
depends_on = None

_ANY_REGISTER_KEY = ("eregister.observe", "eregister.qc", "eregister.send")

# (new key, action, description, keys whose holders gain it)
NEW_KEYS: tuple[tuple[str, str, str, tuple[str, ...]], ...] = (
    (
        "eregister.bufr.override",
        "override",
        "Let a failed BUFR check of another observer's observation be sent anyway",
        ("eregister.qc",),
    ),
    (
        "eregister.stations.manage",
        "manage",
        "Add and edit register stations and change their pressure settings",
        ("eregister.qc",),
    ),
    (
        "eregister.observations.accept",
        "accept",
        "Accept a register observation (acceptance sends it to WIS2 and email)",
        _ANY_REGISTER_KEY,
    ),
    (
        "eregister.observations.reject",
        "reject",
        "Reject a register observation",
        _ANY_REGISTER_KEY,
    ),
    (
        "eregister.observations.reopen",
        "reopen",
        "Reopen an accepted or rejected register observation",
        _ANY_REGISTER_KEY,
    ),
    (
        "eregister.observations.review",
        "review",
        "Record a review of another observer's register observation",
        _ANY_REGISTER_KEY,
    ),
    (
        "eregister.observations.correct",
        "correct",
        "Save a correction that supersedes a register observation",
        _ANY_REGISTER_KEY,
    ),
    (
        "eregister.observations.email",
        "email",
        "Email a register observation by hand",
        ("eregister.send",),
    ),
    (
        "eregister.observations.publish",
        "publish",
        "Queue a register observation for WIS2 by hand",
        ("eregister.send",),
    ),
)


def upgrade() -> None:
    for key, action, description, sources in NEW_KEYS:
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
                WHERE held.key = ANY(:sources) AND new_permission.key = :key
                ON CONFLICT DO NOTHING
                """
            ).bindparams(sources=list(sources), key=key)
        )


def downgrade() -> None:
    for key, _action, _description, _sources in NEW_KEYS:
        op.execute(
            sa.text(
                """
                DELETE FROM role_permission
                WHERE permission_id IN (SELECT id FROM permission WHERE key = :key)
                """
            ).bindparams(key=key)
        )
