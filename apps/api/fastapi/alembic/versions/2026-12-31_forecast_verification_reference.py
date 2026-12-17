"""Forecast verification: reference forecasts from Open-Meteo (#2426).

Additive: two new tables in the ``forecast_verification`` schema, no existing row
or column changes. ``reference_forecast`` keeps each reference model's daily values
by issue day; ``reference_fetch`` is the time of the last successful fetch.

Revision ID: forecastreference20261231
Revises: wxproductactions20261217
"""

import sqlalchemy as sa

from alembic import op

revision = "forecastreference20261231"
down_revision = "wxproductactions20261217"
branch_labels = None
depends_on = None

SCHEMA = "forecast_verification"


def upgrade() -> None:
    op.create_table(
        "reference_forecast",
        sa.Column("source", sa.String(length=30), nullable=False),
        sa.Column("station_id", sa.String(length=20), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("issued_on", sa.Date(), nullable=False),
        sa.Column("max_c", sa.Numeric(precision=4, scale=1), nullable=True),
        sa.Column("min_c", sa.Numeric(precision=4, scale=1), nullable=True),
        sa.Column("precipitation_mm", sa.Numeric(precision=6, scale=1), nullable=True),
        sa.Column("fetched_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint(
            "source",
            "station_id",
            "day",
            "issued_on",
            name=op.f("reference_forecast_pkey"),
        ),
        schema=SCHEMA,
    )
    op.create_table(
        "reference_fetch",
        sa.Column("feed", sa.String(length=30), nullable=False),
        sa.Column("fetched_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("feed", name=op.f("reference_fetch_pkey")),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_table("reference_fetch", schema=SCHEMA)
    op.drop_table("reference_forecast", schema=SCHEMA)
