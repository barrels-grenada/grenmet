"""Case engine: say that somebody was made the owner of an action by mistake.

``worker_ids`` keeps who marked an action done and who owned it at that moment;
``owner_corrections`` keeps each statement. Additive. Until now nobody recorded who only
passed an action on, so everybody named so far counts as having worked on it.

If an image from before this revision served the database meanwhile, run the UPDATE of
``upgrade`` again for the actions it changed: that image does not fill ``worker_ids``.
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "casesownercorrect20270115"
down_revision = "inspfindingchange20270115"
branch_labels = None
depends_on = None

COLUMNS = ("worker_ids", "owner_corrections")


def upgrade() -> None:
    for name in COLUMNS:
        op.add_column(
            "action",
            sa.Column(
                name,
                postgresql.JSONB(astext_type=sa.Text()),
                nullable=False,
                server_default="[]",
            ),
            schema="cases",
        )
    op.execute("UPDATE cases.action SET worker_ids = doer_ids")


def downgrade() -> None:
    bind = op.get_bind()
    # Keep writes out between the counts and the drops.
    bind.execute(sa.text("LOCK TABLE cases.action IN ACCESS EXCLUSIVE MODE"))
    # The upgrade copied doer_ids. Empty worker lists are also safe to drop.
    corrections, worked = bind.execute(
        sa.text(
            """
            SELECT coalesce(sum(jsonb_array_length(owner_corrections)), 0),
                   count(*) FILTER (WHERE worker_ids <> '[]' AND worker_ids <> doer_ids)
            FROM cases.action
            """
        )
    ).one()
    found = {
        "owner correction statements": corrections,
        "actions with recorded workers": worked,
    }
    present = [f"{label} {count}" for label, count in found.items() if count]
    if present:
        raise RuntimeError("Downgrade refused. Found " + ", ".join(present) + ".")

    for name in reversed(COLUMNS):
        op.drop_column("action", name, schema="cases")
