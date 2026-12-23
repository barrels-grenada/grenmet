"""Staff bus: the time the driver pressed a stop mark, when it is believable."""

from alembic import op

revision = "transport_0008"
down_revision = "transport_0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE run_stop_arrivals ADD COLUMN pressed_at TIMESTAMPTZ")


def downgrade() -> None:
    raise RuntimeError("Transport runs are retained data and cannot be downgraded")
