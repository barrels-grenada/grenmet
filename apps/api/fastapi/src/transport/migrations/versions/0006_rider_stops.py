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
          direction bus_direction NOT NULL,
          saved_at TIMESTAMPTZ NOT NULL
        )
    """)
    op.execute(  # migration-safety: the table is created here and holds no rows
        "CREATE INDEX rider_stops_stop_idx ON rider_stops (stop_id)"
    )


def downgrade() -> None:
    raise RuntimeError("Transport rider data is retained and cannot be downgraded")
