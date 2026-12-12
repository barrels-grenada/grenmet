"""Redact the usernames in the audit rows of accounts deleted before #2692.

DATA-CHANGING (no schema change). Account deletion now replaces the old and new
username in the account's ``record_type="username"`` audit rows with "[redacted]".
This revision does the same for accounts anonymised earlier (username starts with
``deleted-``): only the ``username`` field of those rows, nothing else. Rows, actions,
actors, times and the other fields stay. Idempotent: a redacted value is left alone.

Downgrade does nothing: the original names are not kept anywhere, by design.

Revision ID: redactusernames20261206
Revises: trimusernames20261205
"""

import json

import sqlalchemy as sa

from alembic import op

revision = "redactusernames20261206"
down_revision = "trimusernames20261205"
branch_labels = None
depends_on = None

REDACTED = "[redacted]"


def upgrade() -> None:
    bind = op.get_bind()
    rows = bind.execute(
        sa.text(
            """
            SELECT a.id, a.changes
            FROM audit_entry a
            JOIN "user" u ON a.entity_id = u.id::text
            WHERE a.entity_type = 'account'
              AND a.record_type = 'username'
              AND lower(btrim(u.username)) LIKE 'deleted-%'
            """
        )
    ).all()
    for entry_id, changes in rows:
        if isinstance(changes, str):
            changes = json.loads(changes)
        new, changed = [], False
        for change in changes:
            if change.get("field") == "username" and (
                change.get("old") != REDACTED or change.get("new") != REDACTED
            ):
                change = {**change, "old": REDACTED, "new": REDACTED}
                changed = True
            new.append(change)
        if changed:
            bind.execute(
                sa.text(
                    "UPDATE audit_entry SET changes = CAST(:c AS json) WHERE id = :i"
                ),
                {"c": json.dumps(new), "i": entry_id},
            )


def downgrade() -> None:
    # The names are gone on purpose; nothing to restore.
    pass
