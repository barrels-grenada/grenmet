"""The conditions for an access pass, and when a revoked card came back (#1888)

Revision ID: passconditions20270115
Revises: fleetvehiclechange20270115
Create Date: 2027-01-15

Additive: a new, empty table with one row for each published version, and an empty column.
"""

import sqlalchemy as sa

from alembic import op

revision = "passconditions20270115"
down_revision = "fleetvehiclechange20270115"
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
    op.add_column(
        "access_pass",
        sa.Column("collected_at", sa.DateTime(), nullable=True),
        schema="passes",
    )


def downgrade() -> None:
    op.drop_column("access_pass", "collected_at", schema="passes")
    op.drop_table("conditions", schema="passes")
