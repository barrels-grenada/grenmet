"""Barrels Parking: the empty ``carpark`` schema.

Additive: no existing row or column changes. The first table comes in its own
migration.

Revision ID: carparkschema20270115
Revises: incidentreport20270115
"""

from alembic import op

revision = "carparkschema20270115"
down_revision = "incidentreport20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE SCHEMA IF NOT EXISTS carpark")


def downgrade() -> None:
    # Refuses while a table is left in it: this never deletes records.
    op.execute("DROP SCHEMA IF EXISTS carpark")
