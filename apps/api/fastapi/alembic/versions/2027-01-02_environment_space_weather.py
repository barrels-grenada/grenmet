"""NOAA SWPC space weather (#2430).

Additive: three tables in the ``environment`` schema: the current scales (one row),
one row per SWPC alert, and the time of the last successful fetch.

Revision ID: spaceweather20270102
Revises: forecastreference20261231
"""

import sqlalchemy as sa

from alembic import op

revision = "spaceweather20270102"
down_revision = "forecastreference20261231"
branch_labels = None
depends_on = None

SCHEMA = "environment"


def upgrade() -> None:
    op.create_table(
        "space_weather_scale",
        sa.Column("scope", sa.String(20), nullable=False),
        sa.Column("observed_at", sa.DateTime(), nullable=True),
        sa.Column("geomagnetic", sa.Integer(), nullable=True),
        sa.Column("geomagnetic_text", sa.String(40), nullable=True),
        sa.Column("solar_radiation", sa.Integer(), nullable=True),
        sa.Column("solar_radiation_text", sa.String(40), nullable=True),
        sa.Column("radio_blackout", sa.Integer(), nullable=True),
        sa.Column("radio_blackout_text", sa.String(40), nullable=True),
        sa.Column("fetched_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("scope", name=op.f("pk_space_weather_scale")),
        schema=SCHEMA,
    )
    op.create_table(
        "space_weather_alert",
        sa.Column("alert_id", sa.String(80), nullable=False),
        sa.Column("product_id", sa.String(20), nullable=False),
        sa.Column("issued_at", sa.DateTime(), nullable=False),
        sa.Column("headline", sa.String(200), nullable=True),
        sa.Column("message", sa.String(2000), nullable=False),
        sa.Column("fetched_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("alert_id", name=op.f("pk_space_weather_alert")),
        schema=SCHEMA,
    )
    op.create_table(
        "space_weather_fetch",
        sa.Column("feed", sa.String(30), nullable=False),
        sa.Column("fetched_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("feed", name=op.f("pk_space_weather_fetch")),
        schema=SCHEMA,
    )
    # migration-safety: the table was created a statement ago and is empty
    op.create_index(
        "ix_space_weather_alert_issued_at",
        "space_weather_alert",
        ["issued_at"],
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_space_weather_alert_issued_at",
        table_name="space_weather_alert",
        schema=SCHEMA,
    )
    op.drop_table("space_weather_alert", schema=SCHEMA)
    op.drop_table("space_weather_scale", schema=SCHEMA)
    op.drop_table("space_weather_fetch", schema=SCHEMA)
