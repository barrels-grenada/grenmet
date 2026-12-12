"""Cleaner clock-in on a shift assignment (#2892).

Additive. Contractor cleaners have no HR employment, so the HR clock cannot
record their attendance. One row per shift assignment: ``clocked_in_at`` is the
database clock, never the phone's. The per-assignment unique index makes a
retry return the same record; the per-cleaner key index backs the offline
outbox idempotency key. Nothing is deleted.
"""

from alembic import op

revision = "janitorial_0006"
down_revision = "janitorial_0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(  # migration-safety: the table is created in this revision, no rows yet
        """
        CREATE TABLE shift_clock_ins (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          shift_assignment_id UUID NOT NULL UNIQUE REFERENCES shift_assignments(id),
          staff_id UUID NOT NULL REFERENCES staff(id),
          idempotency_key TEXT,
          clocked_in_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          device_time TIMESTAMPTZ
        );
        CREATE UNIQUE INDEX shift_clock_ins_staff_key_idx
          ON shift_clock_ins (staff_id, idempotency_key)
          WHERE idempotency_key IS NOT NULL;
    """
    )


def downgrade() -> None:
    raise NotImplementedError("Clock-in records are retained data")
