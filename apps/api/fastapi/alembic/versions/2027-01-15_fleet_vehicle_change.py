"""The history of a vehicle names the changed detail (#2873)

Revision ID: fleetvehiclechange20270115
Revises: fleetkeycustody20270115
Create Date: 2027-01-15

Additive: three empty columns. Changes recorded before stay without them.
"""

import sqlalchemy as sa

from alembic import op

revision = "fleetvehiclechange20270115"
down_revision = "fleetkeycustody20270115"
branch_labels = None
depends_on = None

COLUMNS = {"text_field": 24, "old_text": 160, "new_text": 160}


def upgrade() -> None:
    for name, length in COLUMNS.items():
        op.add_column(
            "vehicle_event",
            sa.Column(name, sa.String(length), nullable=True),
            schema="fleet",
        )


def downgrade() -> None:
    for name in reversed(COLUMNS):
        op.drop_column("vehicle_event", name, schema="fleet")
