"""schedule state filter index

Revision ID: woschedulestate20270123
Revises: woscheduleend20270123
Create Date: 2027-01-02 00:54:05.122841

"""

import sqlalchemy as sa

from alembic import op
from src.migration_indexes import repair_invalid_index

# revision identifiers, used by Alembic.
revision = "woschedulestate20270123"
down_revision = "woscheduleend20270123"
branch_labels = None
depends_on = None


INDEX = "wo_schedule_state_due_idx"


def upgrade() -> None:
    # Separate revision so the new ended column is committed before the build.
    with op.get_context().autocommit_block():
        repair_invalid_index(op.get_bind(), "schedule", INDEX, schema="workorders")
        op.create_index(
            INDEX,
            "schedule",
            ["organisation_id", "active", "next_due", "id"],
            schema="workorders",
            postgresql_where=sa.text("ended IS FALSE"),
            postgresql_concurrently=True,
            if_not_exists=True,
        )


def downgrade() -> None:
    op.drop_index(INDEX, table_name="schedule", schema="workorders")
