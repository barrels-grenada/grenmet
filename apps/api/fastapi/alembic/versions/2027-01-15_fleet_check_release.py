"""Vehicle checks name the release they were made after (#2873)

Revision ID: fleetcheckrelease20270115
Revises: inspassignee20270115
Create Date: 2027-01-15

Additive. A vehicle that was released before gets the event of its last release; its
earlier checks name none, so the vehicle asks for a new check. A fault keeps who has its
work order; faults with an order from before learn it from the next news.

Code from before this step writes no release_id. When it still ran after the step (a
rolling deploy, or a return to the earlier code only), run the UPDATE below again once
the new code runs everywhere: until then a check from before the last release counts.
"""

import sqlalchemy as sa

from alembic import op

revision = "fleetcheckrelease20270115"
down_revision = "inspassignee20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("vehicle", "vehicle_check"):
        op.add_column(
            table, sa.Column("release_id", sa.Uuid(), nullable=True), schema="fleet"
        )
    op.add_column(
        "defect",
        sa.Column("work_order_assigned_to", sa.Uuid(), nullable=True),
        schema="fleet",
    )
    op.execute(
        """
        UPDATE fleet.vehicle AS v SET release_id = last.id
        FROM (
            SELECT DISTINCT ON (vehicle_id) vehicle_id, id
            FROM fleet.vehicle_event WHERE action = 'released'
            ORDER BY vehicle_id, recorded_at DESC, id DESC
        ) AS last
        WHERE last.vehicle_id = v.id
        """
    )


def downgrade() -> None:
    op.drop_column("defect", "work_order_assigned_to", schema="fleet")
    for table in ("vehicle_check", "vehicle"):
        op.drop_column(table, "release_id", schema="fleet")
