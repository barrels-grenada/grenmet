"""Staff bus: who in the office is dealing with a run."""

from alembic import op

revision = "transport_0007"
down_revision = "transport_0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE runs
          ADD COLUMN handled_by UUID,
          ADD COLUMN handled_at TIMESTAMPTZ
    """)


def downgrade() -> None:
    raise RuntimeError("Transport runs are retained data and cannot be downgraded")
