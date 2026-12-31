"""Keep who has the work order of a finding, and whether it was solved unheard."""

import sqlalchemy as sa

from alembic import op

revision = "inspassignee20270115"
down_revision = "inspfindingchange20270115"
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
    op.add_column(
        "finding",
        sa.Column(
            "repairer_unknown", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
        schema="inspections",
    )


def downgrade() -> None:
    op.drop_column("finding", "repairer_unknown", schema="inspections")
    op.drop_column("finding", "work_order_team", schema="inspections")
    op.drop_column("finding", "work_order_assigned_to", schema="inspections")
