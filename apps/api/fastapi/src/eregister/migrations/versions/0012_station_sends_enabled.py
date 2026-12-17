"""Per-station send switch (#4228).

Additive on the eRegister chain only. ``sends_enabled`` decides whether approving a
station's observation queues the WIS2 file and the email. It defaults to true, so
sending stays on exactly as before; turning it off records the approval only. Hand
sends are not affected. The downgrade drops the column.
"""

from alembic import op

revision = "eregister_0012"
down_revision = "eregister_0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE observations.stations"
        " ADD COLUMN sends_enabled boolean NOT NULL DEFAULT true"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE observations.stations DROP COLUMN sends_enabled")
