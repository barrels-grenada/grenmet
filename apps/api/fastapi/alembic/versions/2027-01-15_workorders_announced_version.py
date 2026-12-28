"""Remember the last version of a work order that its source was told.

Orders from before this column keep null. Settlement can check their audited
status transition when the source has an older version.
"""

import sqlalchemy as sa

from alembic import op

revision = "woannounced20270115"
down_revision = "insppreviousorder20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "work_order",
        sa.Column("announced_version", sa.Integer(), nullable=True),
        schema="workorders",
    )


def downgrade() -> None:
    op.drop_column("work_order", "announced_version", schema="workorders")
