"""First hour that eRegister may send for a station.

Additive on the eRegister chain only. Before ``send_from`` another system reports the
station, so those hours are record only whatever the switch says. Nullable with no
default: nothing is known about who sends until a person sets it, and switching sending
on is refused without it. The downgrade drops the column.
"""

from alembic import op

revision = "eregister_0019"
down_revision = "eregister_0018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE observations.stations ADD COLUMN send_from timestamptz")


def downgrade() -> None:
    op.execute("ALTER TABLE observations.stations DROP COLUMN send_from")
