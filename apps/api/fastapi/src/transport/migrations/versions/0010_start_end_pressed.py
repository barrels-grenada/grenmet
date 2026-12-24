"""Staff bus: the time the driver pressed Start and End, when it is believable."""

from alembic import op

revision = "transport_0010"
down_revision = "transport_0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE runs
          ADD COLUMN start_pressed_at TIMESTAMPTZ,
          ADD COLUMN end_pressed_at TIMESTAMPTZ
    """)


def downgrade() -> None:
    raise RuntimeError("Transport runs are retained data and cannot be downgraded")
