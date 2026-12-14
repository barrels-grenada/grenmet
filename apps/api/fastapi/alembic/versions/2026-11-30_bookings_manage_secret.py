"""Bookings: readable manage links, ``<REFERENCE>-<secret>`` (issue #1952).

Additive only:

- ``bookings.booking.manage_secret_hash`` (nullable, 64): SHA-256 of the 22-character
  secret in the new manage link (``src/bookings/manage_secret.py``).
- ``ix_booking_manage_reference``: on ``reference``, partial (``manage_secret_hash IS
  NOT NULL``), built ``CONCURRENTLY`` so writes continue. The manage routes select by
  reference across businesses and compare the secret's hash in constant time.

No backfill, by design: only a secret's hash is stored, so an existing booking cannot
be given a new link its customer already holds. Existing bookings keep their legacy
token and signed links; new bookings get both hashes (the legacy one stays the switch
that retention clears). The previous release ignores the column, so bookings it makes
during a rolling deploy simply have no readable link.

The column is added under a 5 s lock timeout, so the upgrade fails fast instead of
queueing behind traffic. Each step skips what exists, so a failed deploy can re-run.
The downgrade drops the index and the column; readable links then stop working and
the legacy token and signed links carry on.

Revision ID: bookingmanagesecret20261130
Revises: bookingreminderlead20261130
"""

from alembic import op
from src.migration_indexes import repair_invalid_index

revision = "bookingmanagesecret20261130"
down_revision = "bookingreminderlead20261130"
branch_labels = None
depends_on = None

_SCHEMA = "bookings"
_INDEX = "ix_booking_manage_reference"


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(
        "ALTER TABLE bookings.booking ADD COLUMN IF NOT EXISTS "
        "manage_secret_hash varchar(64)"
    )
    # Commits the ALTER TABLE first: CREATE INDEX CONCURRENTLY cannot run in a
    # transaction block.
    with op.get_context().autocommit_block():
        # An interrupted concurrent build leaves an invalid index behind (#2118), and
        # ``if_not_exists`` would keep it: rebuild that one in place, first dropping
        # failed ``_ccnew`` leftovers (``src/migration_indexes.py``, #3768).
        repair_invalid_index(op.get_bind(), "booking", _INDEX, schema=_SCHEMA)
        op.create_index(
            _INDEX,
            "booking",
            ["reference"],
            schema=_SCHEMA,
            postgresql_where="manage_secret_hash IS NOT NULL",
            postgresql_concurrently=True,
            if_not_exists=True,
        )


def downgrade() -> None:
    op.drop_index(_INDEX, table_name="booking", schema=_SCHEMA, if_exists=True)
    op.drop_column("booking", "manage_secret_hash", schema=_SCHEMA)
