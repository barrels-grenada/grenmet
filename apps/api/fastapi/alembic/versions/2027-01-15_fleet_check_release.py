"""Vehicle checks name the release they were made after (#2873)

Revision ID: fleetcheckrelease20270115
Revises: incidentreport20270115
Create Date: 2027-01-15

Additive. A vehicle that was released before gets the event of its last release; its
earlier checks name none, so the vehicle asks for a new check.
"""

import sqlalchemy as sa

from alembic import op

revision = "fleetcheckrelease20270115"
down_revision = "incidentreport20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("vehicle", "vehicle_check"):
        op.add_column(
            table, sa.Column("release_id", sa.Uuid(), nullable=True), schema="fleet"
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
    for table in ("vehicle_check", "vehicle"):
        op.drop_column(table, "release_id", schema="fleet")
