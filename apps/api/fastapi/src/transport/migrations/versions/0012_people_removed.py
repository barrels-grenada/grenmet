"""Staff bus: which old check-ins and driver marks no longer name a person.

Additive. The nightly job (``jobs.remove_people``) puts a random id in the place of the
account id and sets the time here; the trip, the stop and the times stay.
"""

from alembic import op

revision = "transport_0012"
down_revision = "transport_0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE check_ins ADD COLUMN person_removed_at TIMESTAMPTZ")
    op.execute("ALTER TABLE run_steps ADD COLUMN person_removed_at TIMESTAMPTZ")


def downgrade() -> None:
    raise RuntimeError("Transport rider data is retained and cannot be downgraded")
