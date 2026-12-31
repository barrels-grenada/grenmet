"""Count the changes of a finding that its work order has to hear of."""

import sqlalchemy as sa

from alembic import op

revision = "inspfindingchange20270115"
down_revision = "wosourcechange20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "finding",
        sa.Column(
            "work_order_changes", sa.Integer(), nullable=False, server_default="0"
        ),
        schema="inspections",
    )


def downgrade() -> None:
    op.drop_column("finding", "work_order_changes", schema="inspections")
