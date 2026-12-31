"""Keep which answer the sender of an answer saw at the same point.

Such an answer takes the place of the one it names, whatever the two clocks say.
Answers from before this column keep null and are ordered by time alone.
"""

import sqlalchemy as sa

from alembic import op

revision = "inspanswerseen20270117"
down_revision = "woannounced20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "answer",
        sa.Column("seen_key", sa.String(100), nullable=True),
        schema="inspections",
    )


def downgrade() -> None:
    op.drop_column("answer", "seen_key", schema="inspections")
