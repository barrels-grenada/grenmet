"""maintenance asset version

Revision ID: woassetversion20270123
Revises: woschedule20270123
Create Date: 2027-01-02 01:39:06.223887

"""

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision = "woassetversion20270123"
down_revision = "woschedule20270123"
branch_labels = None
depends_on = None


# The worker locks schedule before asset. Release the schedule DDL lock
# before touching asset so a migration never holds both locks at once.
def upgrade() -> None:
    with op.get_context().autocommit_block():
        op.add_column(
            "asset",
            sa.Column("version", sa.Integer(), server_default="1", nullable=False),
            schema="workorders",
            if_not_exists=True,
        )


def downgrade() -> None:
    context = op.get_context()
    # A caller running history inside its own rollback must retain that transaction.
    if context._in_external_transaction:
        op.drop_column("asset", "version", schema="workorders")
        return
    with context.autocommit_block():
        op.drop_column("asset", "version", schema="workorders", if_exists=True)
