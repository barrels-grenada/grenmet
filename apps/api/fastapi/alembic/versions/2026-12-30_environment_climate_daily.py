"""NASA POWER daily climate rows (#2425).

Additive: one table in the ``environment`` schema, one row per point and day.

Revision ID: climatedaily20261230
Revises: monitoringuptime20261229
"""

import sqlalchemy as sa

from alembic import op

revision = "climatedaily20261230"
down_revision = "monitoringuptime20261229"
branch_labels = None
depends_on = None

SCHEMA = "environment"


def upgrade() -> None:
    op.create_table(
        "climate_daily",
        sa.Column("point_id", sa.String(60), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("precipitation_mm", sa.Float(), nullable=True),
        sa.Column("solar_kwh_m2", sa.Float(), nullable=True),
        sa.Column("fetched_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("point_id", "day", name=op.f("pk_climate_daily")),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_table("climate_daily", schema=SCHEMA)
