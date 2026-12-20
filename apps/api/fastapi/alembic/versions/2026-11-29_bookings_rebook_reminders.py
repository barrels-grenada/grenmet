"""Bookings: reminders to book again, asked for at booking (issue #2054).

Additive: one column on ``bookings.service``, one on ``bookings.booking`` and one
partial index.

- ``service.rebook_after_days`` (nullable integer, 1 to 365): the business offers
  customers one email reminder to book again this many days after the visit.
  Null (every existing row) means no offer.
- ``booking.rebook_reminder`` (not null, default false): the customer ticked the
  box when booking. Existing rows become false: nobody asked.
- ``ix_booking_rebook_due`` on ``booking(ends_at) WHERE rebook_reminder``: the
  hourly job reads only the bookings that asked. Built concurrently, so booking
  writes are never blocked while it builds.

Re-runnable after a failed concurrent index build (#2074): the upgrade uses IF NOT EXISTS
and rebuilds a leftover invalid index with REINDEX CONCURRENTLY; the end state is unchanged.

The downgrade drops the index and the two columns and nothing else.

Revision ID: bookingrebook20261129
Revises: schemarelease20261128
"""

import sqlalchemy as sa

from alembic import op

revision = "bookingrebook20261129"
down_revision = "schemarelease20261128"
branch_labels = None
depends_on = None

_SCHEMA = "bookings"
_INDEX_VALID = sa.text(
    "SELECT i.indisvalid FROM pg_index i "
    "JOIN pg_class c ON c.oid = i.indexrelid "
    "JOIN pg_namespace n ON n.oid = c.relnamespace "
    "WHERE n.nspname = 'bookings' AND c.relname = 'ix_booking_rebook_due'"
)


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    # Re-runnable (#2074): a failed CREATE INDEX CONCURRENTLY leaves an invalid index
    # behind and the revision unrecorded, so a second run starts with the columns and
    # the constraint already in place. Same end state as a clean run.
    op.execute(
        "ALTER TABLE bookings.service ADD COLUMN IF NOT EXISTS rebook_after_days integer"
    )
    op.execute(
        """
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint
                WHERE conname = 'service_rebook_after_days_check'
                  AND conrelid = 'bookings.service'::regclass
            ) THEN
                ALTER TABLE bookings.service
                    ADD CONSTRAINT service_rebook_after_days_check
                    CHECK (rebook_after_days IS NULL OR rebook_after_days BETWEEN 1 AND 365);
            END IF;
        END $$
        """
    )
    op.execute(
        "ALTER TABLE bookings.booking "
        "ADD COLUMN IF NOT EXISTS rebook_reminder boolean NOT NULL DEFAULT false"
    )
    # Built concurrently: bookings are written on every booking and status change.
    # An interrupted concurrent build leaves an INVALID index of this name, which
    # IF NOT EXISTS would keep, so rebuild it in place (REINDEX CONCURRENTLY builds a
    # fresh index beside it and swaps it in; no drop, as in
    # ``bookingrefindexrepair20261129``). A missing index is created, a valid one kept.
    valid = op.get_bind().scalar(_INDEX_VALID)  # migration-safety: no destructive ops
    with op.get_context().autocommit_block():
        if valid is False:
            op.execute("REINDEX INDEX CONCURRENTLY bookings.ix_booking_rebook_due")
        else:
            op.execute(
                "CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_booking_rebook_due "
                "ON bookings.booking (ends_at) WHERE rebook_reminder"
            )


def downgrade() -> None:
    op.drop_index("ix_booking_rebook_due", table_name="booking", schema=_SCHEMA)
    op.drop_column("booking", "rebook_reminder", schema=_SCHEMA)
    op.drop_constraint(
        op.f("service_rebook_after_days_check"),
        "service",
        schema=_SCHEMA,
        type_="check",
    )
    op.drop_column("service", "rebook_after_days", schema=_SCHEMA)
