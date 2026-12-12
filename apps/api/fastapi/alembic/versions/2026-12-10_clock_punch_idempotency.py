"""Idempotency key, device time and location accuracy on phone clock punches (#3309).

Additive only and re-runnable after a failed index build: three nullable columns on ``hr.clock_punch`` and a partial unique
index on (user_id, idempotency_key) where a key is present. Existing rows and
callers that send no key are untouched. Keys are cleared after a bounded window by
the clock service, so the index only guards recent replays. Downgrade drops them.

Revision ID: clockidem20261210
Revises: passkeys20261208
"""

import sqlalchemy as sa

from alembic import op

revision = "clockidem20261210"
down_revision = "passkeys20261208"
branch_labels = None
depends_on = None


_INDEX = "uq_hr_clock_punch_user_idempotency_key"
_COLUMNS = (
    ("idempotency_key", sa.String(length=100)),
    ("device_time", sa.DateTime()),
    ("location_accuracy_m", sa.Float()),
)
_VALID_CHECK = sa.text(
    "SELECT i.indisvalid FROM pg_index i "
    "JOIN pg_class c ON c.oid = i.indexrelid "
    "JOIN pg_namespace n ON n.oid = c.relnamespace "
    "WHERE n.nspname = 'hr' AND c.relname = :name"
)


def upgrade() -> None:
    # Re-runnable: the columns commit before the concurrent index build, and a failed
    # build leaves the revision unstamped, so each step skips what exists and an
    # invalid index is rebuilt with REINDEX CONCURRENTLY, as in
    # ``2026-12-08_passkeys.py``.
    existing = {
        column["name"]
        for column in sa.inspect(op.get_bind()).get_columns("clock_punch", schema="hr")
    }
    for name, column_type in _COLUMNS:
        if name not in existing:
            op.add_column(
                "clock_punch", sa.Column(name, column_type, nullable=True), schema="hr"
            )
    with op.get_context().autocommit_block():
        if op.get_bind().scalar(_VALID_CHECK, {"name": _INDEX}) is False:
            op.execute(f"REINDEX INDEX CONCURRENTLY hr.{_INDEX}")
        op.create_index(
            _INDEX,
            "clock_punch",
            ["user_id", "idempotency_key"],
            unique=True,
            schema="hr",
            postgresql_where=sa.text("idempotency_key IS NOT NULL"),
            postgresql_concurrently=True,
            if_not_exists=True,
        )


def downgrade() -> None:
    op.drop_index(
        "uq_hr_clock_punch_user_idempotency_key",
        table_name="clock_punch",
        schema="hr",
    )
    op.drop_column("clock_punch", "location_accuracy_m", schema="hr")
    op.drop_column("clock_punch", "device_time", schema="hr")
    op.drop_column("clock_punch", "idempotency_key", schema="hr")
