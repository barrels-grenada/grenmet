"""NASA EONET natural events near Grenada (#2430).

Additive: two tables in the ``environment`` schema: one row per EONET event, and
the time of the last successful fetch.

Revision ID: naturalevent20270101
Revises: forecastreference20261231
"""

import sqlalchemy as sa

from alembic import op

revision = "naturalevent20270101"
down_revision = "forecastreference20261231"
branch_labels = None
depends_on = None

SCHEMA = "environment"


def upgrade() -> None:
    op.create_table(
        "natural_event",
        sa.Column("event_id", sa.String(40), nullable=False),
        sa.Column("title", sa.String(300), nullable=False),
        sa.Column("category_id", sa.String(40), nullable=False),
        sa.Column("category_title", sa.String(80), nullable=False),
        sa.Column("event_date", sa.DateTime(), nullable=False),
        sa.Column("latitude", sa.Float(), nullable=False),
        sa.Column("longitude", sa.Float(), nullable=False),
        sa.Column("distance_km", sa.Float(), nullable=False),
        sa.Column("closed_at", sa.DateTime(), nullable=True),
        sa.Column("magnitude_value", sa.Float(), nullable=True),
        sa.Column("magnitude_unit", sa.String(30), nullable=True),
        sa.Column("source_id", sa.String(40), nullable=True),
        sa.Column("url", sa.String(500), nullable=True),
        sa.Column("fetched_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("event_id", name=op.f("pk_natural_event")),
        schema=SCHEMA,
    )
    op.create_table(
        "eonet_fetch",
        sa.Column("feed", sa.String(30), nullable=False),
        sa.Column("fetched_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("feed", name=op.f("pk_eonet_fetch")),
        schema=SCHEMA,
    )
    # migration-safety: the table was created a statement ago and is empty
    op.create_index(
        "ix_natural_event_event_date", "natural_event", ["event_date"], schema=SCHEMA
    )


def downgrade() -> None:
    op.drop_index(
        "ix_natural_event_event_date", table_name="natural_event", schema=SCHEMA
    )
    op.drop_table("natural_event", schema=SCHEMA)
    op.drop_table("eonet_fetch", schema=SCHEMA)
