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
    # Without the statements everybody who had the action counts as an owner again.
    op.execute(
        """
        UPDATE cases.action SET doer_ids = (
            SELECT jsonb_agg(person ORDER BY person) FROM (
                SELECT jsonb_array_elements_text(doer_ids) AS person
                UNION
                SELECT said ->> 'user_id'
                FROM jsonb_array_elements(owner_corrections) AS said
            ) AS people
        )
        WHERE owner_corrections <> '[]'
        """
    )
    for name in reversed(COLUMNS):
        op.drop_column("action", name, schema="cases")
