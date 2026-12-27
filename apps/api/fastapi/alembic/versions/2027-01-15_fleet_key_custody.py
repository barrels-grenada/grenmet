"""Keys name the step that last moved them (#2873)

Revision ID: fleetkeycustody20270115
Revises: fleetcheckrelease20270115
Create Date: 2027-01-15

Additive. Existing keys get the last event that moved them.

Code from before this step writes no custody_id. When it still ran after the step (a
rolling deploy, or a return to the earlier code only), run the UPDATE below again once
the new code runs everywhere: until then a key it moved cannot be taken back.
"""

import sqlalchemy as sa

from alembic import op

revision = "fleetkeycustody20270115"
down_revision = "fleetcheckrelease20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "key", sa.Column("custody_id", sa.Uuid(), nullable=True), schema="fleet"
    )
    op.execute(
        """
        UPDATE fleet.key AS k SET custody_id = last.id
        FROM (
            SELECT DISTINCT ON (key_id) key_id, id
            FROM fleet.key_event
            WHERE action IN
                ('signed_out', 'handed_over', 'taken_back', 'reported_lost', 'found')
            ORDER BY key_id, recorded_at DESC, id DESC
        ) AS last
        WHERE last.key_id = k.id
        """
    )


def downgrade() -> None:
    op.drop_column("key", "custody_id", schema="fleet")
