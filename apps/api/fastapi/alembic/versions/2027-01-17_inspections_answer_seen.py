"""Keep which answers the sender of an answer saw at the same point.

Such an answer takes the place of those it names, whatever the clocks say. Answers
from before these columns name none and are ordered by time alone. Going back is
refused once an answer names another: a signed inspection could then show an answer
that nobody signed.
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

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
    op.add_column(
        "answer",
        sa.Column("seen_faults", JSONB(), server_default="[]", nullable=False),
        schema="inspections",
    )


def downgrade() -> None:
    op.execute("LOCK TABLE inspections.answer IN ACCESS EXCLUSIVE MODE")
    naming = op.get_bind().scalar(
        sa.text(
            "SELECT count(*) FROM inspections.answer "
            "WHERE seen_key <> '' OR seen_faults <> '[]'"
        )
    )
    if naming:
        raise RuntimeError(
            f"Downgrade refused. Found answers that name another {naming}."
        )
    op.drop_column("answer", "seen_faults", schema="inspections")
    op.drop_column("answer", "seen_key", schema="inspections")
