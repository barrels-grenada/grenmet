"""The budget deputy: whether the person named can sign (#1894)

Revision ID: budgetdeputystate20270115
Revises: budgetsigners20270115
Create Date: 2027-01-15

Additive columns. The next check records what it finds.
"""

import sqlalchemy as sa

from alembic import op

revision = "budgetdeputystate20270115"
down_revision = "budgetsigners20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "budget_deputy",
        sa.Column("can_sign", sa.Boolean(), server_default=sa.true(), nullable=False),
        schema="stores",
    )
    op.add_column(
        "budget_deputy",
        sa.Column("can_sign_changed_at", sa.DateTime(), nullable=True),
        schema="stores",
    )


def downgrade() -> None:
    op.drop_column("budget_deputy", "can_sign_changed_at", schema="stores")
    op.drop_column("budget_deputy", "can_sign", schema="stores")
