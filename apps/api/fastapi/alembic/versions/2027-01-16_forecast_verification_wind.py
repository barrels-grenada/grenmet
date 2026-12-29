"""Forecast verification: wind, both nights, persistence and the rules used (#4102).

A separate table keeps the old worker and API on their own scores.

Revision ID: verifwind20270116
Revises: aviationmetduties20270118
"""

import sqlalchemy as sa

from alembic import op

revision = "verifwind20270116"
down_revision = "aviationmetduties20270118"
branch_labels = None
depends_on = None

SCHEMA = "forecast_verification"
_KNOTS = sa.Numeric(precision=5, scale=1)
_CELSIUS = sa.Numeric(precision=4, scale=1)
COLUMNS: tuple[tuple[str, sa.types.TypeEngine[object]], ...] = (
    ("forecast_tonight_min_c", _CELSIUS),
    ("observed_tonight_min_c", _CELSIUS),
    ("forecast_wind_from_deg", sa.SmallInteger()),
    ("forecast_wind_to_deg", sa.SmallInteger()),
    ("forecast_wind_min_kt", _KNOTS),
    ("forecast_wind_max_kt", _KNOTS),
    ("forecast_gust_kt", _KNOTS),
    ("observed_wind_max_kt", _KNOTS),
    ("observed_wind_mean_kt", _KNOTS),
    ("observed_wind_dir_deg", sa.SmallInteger()),
    ("observed_wind_hours", sa.SmallInteger()),
    ("observed_gust_kt", _KNOTS),
    ("persistence_max_c", _CELSIUS),
    ("persistence_min_c", _CELSIUS),
    ("persistence_tonight_min_c", _CELSIUS),
    ("persistence_rain", sa.Boolean()),
    ("persistence_wind_max_kt", _KNOTS),
)


def upgrade() -> None:
    op.create_table(
        "daily_score_v2",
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
        *(sa.Column(name, kind, nullable=True) for name, kind in COLUMNS),
        sa.Column("wind_window_complete", sa.Boolean(), nullable=False),
        sa.Column("method", sa.SmallInteger(), nullable=False),
        sa.CheckConstraint(
            "rain_outcome IS NULL OR rain_outcome IN "
            "('hit', 'miss', 'false_alarm', 'correct_negative')",
            name=op.f("daily_score_v2_rain_outcome_check"),
        ),
        sa.PrimaryKeyConstraint("station_id", "day", name=op.f("daily_score_v2_pkey")),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_table("daily_score_v2", schema=SCHEMA)
