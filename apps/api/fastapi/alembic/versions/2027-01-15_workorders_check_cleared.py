"""A checklist item keeps the version of the order that cleared it."""

import sqlalchemy as sa

from alembic import op

revision = "wocheckcleared20270115"
down_revision = "casesownercorrect20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "order_check",
        sa.Column("cleared_version", sa.Integer(), nullable=True),
        schema="workorders",
    )


def downgrade() -> None:
    op.drop_column("order_check", "cleared_version", schema="workorders")
