"""Analytics: the daily count table (#3997, ADR-0075 slice 1).

Additive: a new schema and table, no existing row or column changes. One row per
day, app, event, dimension, organisation and source; counts only.

Revision ID: analyticsdailycount20261222
Revises: eventsscanjobs20261221
"""

import sqlalchemy as sa

from alembic import op

revision = "analyticsdailycount20261222"
down_revision = "eventsscanjobs20261221"
branch_labels = None
depends_on = None

SCHEMA = "analytics"


def upgrade() -> None:
    op.execute(f"CREATE SCHEMA IF NOT EXISTS {SCHEMA}")
    op.create_table(
        "daily_count",
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("app", sa.String(length=60), nullable=False),
        sa.Column("event", sa.String(length=80), nullable=False),
        sa.Column(
            "dimension_name", sa.String(length=60), server_default="", nullable=False
        ),
        sa.Column(
            "dimension_value", sa.String(length=120), server_default="", nullable=False
        ),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("source", sa.String(length=20), nullable=False),
        sa.Column("count", sa.BigInteger(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint(
            "source IN ('server', 'posthog', 'ingest')",
            name=op.f("daily_count_source_check"),
        ),
        sa.CheckConstraint("count >= 0", name=op.f("daily_count_count_check")),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("daily_count_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "day",
            "app",
            "event",
            "dimension_name",
            "dimension_value",
            "organisation_id",
            "source",
            name=op.f("daily_count_pkey"),
        ),
        schema="analytics",
    )
    op.create_index(
        "ix_daily_count_org_day",
        "daily_count",
        ["organisation_id", "day"],
        unique=False,
        schema="analytics",
    )


def downgrade() -> None:
    op.drop_index(
        "ix_daily_count_org_day", table_name="daily_count", schema="analytics"
    )
    op.drop_table("daily_count", schema="analytics")
