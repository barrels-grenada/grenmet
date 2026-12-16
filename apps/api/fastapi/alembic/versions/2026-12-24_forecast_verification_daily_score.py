"""Forecast verification: the daily score table (#4102).

Additive: a new schema and table, no existing row or column changes. One row per
station and Grenada day: the forecast matched, the approved observation and the
errors.

Revision ID: forecastverification20261224
Revises: eventsscanfollowups20261223
"""

import sqlalchemy as sa

from alembic import op

revision = "forecastverification20261224"
down_revision = "aviationmetbriefing20261225"
branch_labels = None
depends_on = None

SCHEMA = "forecast_verification"


def upgrade() -> None:
    op.execute(f"CREATE SCHEMA IF NOT EXISTS {SCHEMA}")
    op.create_table(
        "daily_score",
        sa.Column("station_id", sa.String(length=20), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("forecast_product_id", sa.Uuid(), nullable=False),
        sa.Column("forecast_revision", sa.Integer(), nullable=False),
        sa.Column("forecast_published_at", sa.DateTime(), nullable=False),
        sa.Column("forecast_max_c", sa.Numeric(precision=4, scale=1), nullable=True),
        sa.Column("forecast_min_c", sa.Numeric(precision=4, scale=1), nullable=True),
        sa.Column("forecast_rain", sa.Boolean(), nullable=True),
        sa.Column("observed_max_c", sa.Numeric(precision=4, scale=1), nullable=True),
        sa.Column("observed_min_c", sa.Numeric(precision=4, scale=1), nullable=True),
        sa.Column("observed_rain_mm", sa.Numeric(precision=6, scale=1), nullable=True),
        sa.Column("max_abs_error_c", sa.Numeric(precision=4, scale=1), nullable=True),
        sa.Column("min_abs_error_c", sa.Numeric(precision=4, scale=1), nullable=True),
        sa.Column("rain_outcome", sa.String(length=20), nullable=True),
        sa.Column("scored_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint(
            "rain_outcome IS NULL OR rain_outcome IN "
            "('hit', 'miss', 'false_alarm', 'correct_negative')",
            name=op.f("daily_score_rain_outcome_check"),
        ),
        sa.PrimaryKeyConstraint("station_id", "day", name=op.f("daily_score_pkey")),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_table("daily_score", schema=SCHEMA)
    op.execute(f"DROP SCHEMA IF EXISTS {SCHEMA}")
