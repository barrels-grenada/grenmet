"""Staff bus: cancelled runs, undoing a mark and opening an ended run again.

Additive only: two enum values more and the record of a cancellation.
"""

from alembic import op

revision = "transport_0006"
down_revision = "transport_0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TYPE run_status ADD VALUE IF NOT EXISTS 'cancelled'")
    op.execute("ALTER TYPE run_step_kind ADD VALUE IF NOT EXISTS 'undo'")
    op.execute("ALTER TYPE run_step_kind ADD VALUE IF NOT EXISTS 'reopen'")
    op.execute("""
        ALTER TABLE runs
          ADD COLUMN cancelled_at TIMESTAMPTZ,
          ADD COLUMN cancelled_by UUID,
          ADD COLUMN cancel_reason TEXT
    """)


def downgrade() -> None:
    raise RuntimeError("Transport runs are retained data and cannot be downgraded")
