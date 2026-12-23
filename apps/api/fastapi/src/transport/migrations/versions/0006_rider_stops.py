"""Staff bus: the stop a rider saved, one per person (personal data)."""

from alembic import op

revision = "transport_0006"
down_revision = "transport_0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE rider_stops (
          rider_user_id UUID PRIMARY KEY,
          stop_id INTEGER NOT NULL REFERENCES stops(id),
          direction transport_direction NOT NULL,
          saved_at TIMESTAMPTZ NOT NULL
        )
    """)


def downgrade() -> None:
    raise RuntimeError("Transport rider data is retained and cannot be downgraded")
