"""A checklist item keeps the time of its last change."""

import sqlalchemy as sa

from alembic import op

revision = "wocheckchanged20270115"
down_revision = "casesownercorrect20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "order_check",
        sa.Column("changed_at", sa.DateTime(), nullable=True),
        schema="workorders",
    )
    op.execute("UPDATE workorders.order_check SET changed_at = done_at")


def downgrade() -> None:
    op.drop_column("order_check", "changed_at", schema="workorders")
