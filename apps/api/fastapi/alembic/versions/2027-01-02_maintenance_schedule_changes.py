"""maintenance schedule changes

Revision ID: woschedule20270123
Revises: signalcmsaccess20270122
Create Date: 2027-01-02 00:46:25.757963

"""

import sqlalchemy as sa

from alembic import op
from src.migration_indexes import repair_invalid_index

# revision identifiers, used by Alembic.
revision = "woschedule20270123"
down_revision = "signalcmsaccess20270122"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Build before the column changes so a retry after a failed build starts clean.
    with op.get_context().autocommit_block():
        name = "wo_schedule_org_due_idx"
        repair_invalid_index(op.get_bind(), "schedule", name, schema="workorders")
        op.create_index(
            name,
            "schedule",
            ["organisation_id", "next_due", "id"],
            schema="workorders",
            postgresql_concurrently=True,
            if_not_exists=True,
        )
    op.add_column(
        "asset",
        sa.Column("version", sa.Integer(), server_default="1", nullable=False),
        schema="workorders",
    )
    op.add_column(
        "schedule",
        sa.Column("version", sa.Integer(), server_default="1", nullable=False),
        schema="workorders",
    )
    op.add_column(
        "schedule",
        sa.Column(
            "ended", sa.Boolean(), server_default=sa.text("false"), nullable=False
        ),
        schema="workorders",
    )


def downgrade() -> None:
    op.drop_index("wo_schedule_org_due_idx", table_name="schedule", schema="workorders")
    op.drop_column("schedule", "ended", schema="workorders")
    op.drop_column("schedule", "version", schema="workorders")
    op.drop_column("asset", "version", schema="workorders")
