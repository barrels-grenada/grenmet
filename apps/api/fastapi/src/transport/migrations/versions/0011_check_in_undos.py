"""Staff bus: an undo names the check-in it takes back (personal data)."""

from alembic import op

revision = "transport_0011"
down_revision = "transport_0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE check_ins ADD COLUMN pressed_at TIMESTAMPTZ")
    op.execute("""
        CREATE TABLE check_in_undos (
          rider_user_id UUID NOT NULL,
          pressed_at TIMESTAMPTZ NOT NULL,
          undone_at TIMESTAMPTZ NOT NULL,
          PRIMARY KEY (rider_user_id, pressed_at)
        )
    """)


def downgrade() -> None:
    raise RuntimeError("Transport rider data is retained and cannot be downgraded")
