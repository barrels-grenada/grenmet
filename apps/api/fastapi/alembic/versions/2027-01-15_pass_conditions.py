"""The conditions for an access pass, one row for each published version (#1888)

Revision ID: passconditions20270115
Revises: fleetkeycustody20270115
Create Date: 2027-01-15

Additive: a new, empty table.
"""

import sqlalchemy as sa

from alembic import op

revision = "passconditions20270115"
down_revision = "fleetkeycustody20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "conditions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("published_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("organisation_id", "version"),
        schema="passes",
    )


def downgrade() -> None:
    op.drop_table("conditions", schema="passes")
