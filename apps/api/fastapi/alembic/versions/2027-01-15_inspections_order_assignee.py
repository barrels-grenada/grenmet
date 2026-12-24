"""Keep who has the work order of a finding."""

import sqlalchemy as sa

from alembic import op

revision = "inspassignee20270115"
down_revision = "casesownercorrect20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "finding",
        sa.Column("work_order_assigned_to", sa.Uuid(), nullable=True),
        schema="inspections",
    )
    op.add_column(
        "finding",
        sa.Column("work_order_team", sa.String(length=100), nullable=True),
        schema="inspections",
    )


def downgrade() -> None:
    op.drop_column("finding", "work_order_team", schema="inspections")
    op.drop_column("finding", "work_order_assigned_to", schema="inspections")
