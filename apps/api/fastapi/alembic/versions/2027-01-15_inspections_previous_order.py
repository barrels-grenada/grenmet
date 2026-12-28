"""Remember the last work order reply when a finding is reopened."""

import sqlalchemy as sa

from alembic import op

revision = "insppreviousorder20270115"
down_revision = "budgetdeputystate20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "finding",
        sa.Column("previous_order_request_id", sa.String(length=40), nullable=True),
        schema="inspections",
    )
    op.add_column(
        "finding",
        sa.Column("previous_order_version", sa.Integer(), nullable=True),
        schema="inspections",
    )


def downgrade() -> None:
    op.drop_column("finding", "previous_order_version", schema="inspections")
    op.drop_column("finding", "previous_order_request_id", schema="inspections")
