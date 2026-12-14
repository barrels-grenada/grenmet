"""Let aviation drafts store the user id only (#3423).

``aviation_drafts.actor_name`` becomes nullable: new saves store the id and the name
is looked up when the draft is shown; existing rows keep their name until account
deletion clears it. Expand only: nothing is dropped (the column's removal is a
separate, owner-approved follow-up). The downgrade fills any missing name from the
user id and restores NOT NULL.
"""

import sqlalchemy as sa

from alembic import op

revision = "wxproducts_0008"
down_revision = "wxproducts_0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column(
        "aviation_drafts", "actor_name", nullable=True
    )  # migration-safety: no destructive ops


def downgrade() -> None:
    name = sa.column("actor_name", sa.Text)
    user = sa.column("actor_id", sa.Text)
    op.execute(
        sa.update(sa.table("aviation_drafts", name, user))
        .where(name.is_(None))
        .values(actor_name=user)
    )
    op.alter_column("aviation_drafts", "actor_name", nullable=False)
