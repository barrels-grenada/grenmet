"""What the source of an order said last, so that only its own changes are followed."""

import sqlalchemy as sa

from alembic import op

revision = "wosourcechange20270115"
down_revision = "wocheckchanged20270115"
branch_labels = None
depends_on = None

COLUMNS = {
    "source_change": sa.Integer(),
    "source_priority": sa.String(10),
    "source_solve_before": sa.Date(),
}


def upgrade() -> None:
    for name, kind in COLUMNS.items():
        op.add_column(
            "work_order", sa.Column(name, kind, nullable=True), schema="workorders"
        )


def downgrade() -> None:
    for name in reversed(COLUMNS):
        op.drop_column("work_order", name, schema="workorders")
