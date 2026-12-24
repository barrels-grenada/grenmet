"""Forecast verification: wind, both nights, persistence and the rules used (#4102).

Additive: nullable columns, and ``method`` with 1 for the rows that are there.

Revision ID: verifwind20270116
Revises: incidentreport20270115
"""

import sqlalchemy as sa

from alembic import op

revision = "verifwind20270116"
down_revision = "incidentreport20270115"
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
    for name, kind in COLUMNS:
        op.add_column(
            "daily_score", sa.Column(name, kind, nullable=True), schema=SCHEMA
        )
    op.add_column(
        "daily_score",
        sa.Column("method", sa.SmallInteger(), nullable=False, server_default="1"),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_column("daily_score", "method", schema=SCHEMA)
    for name, _ in reversed(COLUMNS):
        op.drop_column("daily_score", name, schema=SCHEMA)
