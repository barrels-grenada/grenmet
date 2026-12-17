"""USGS earthquake events near Grenada (#2430).

Additive: two tables in the ``environment`` schema: one row per USGS event, and the
time of the last successful fetch.

Revision ID: earthquake20261231
Revises: climatedaily20261230
"""

import sqlalchemy as sa

from alembic import op

revision = "earthquake20261231"
down_revision = "climatedaily20261230"
branch_labels = None
depends_on = None

SCHEMA = "environment"


def upgrade() -> None:
    op.create_table(
        "earthquake",
        sa.Column("event_id", sa.String(60), nullable=False),
        sa.Column("occurred_at", sa.DateTime(), nullable=False),
        sa.Column("magnitude", sa.Float(), nullable=False),
        sa.Column("magnitude_type", sa.String(20), nullable=True),
        sa.Column("place", sa.String(300), nullable=True),
        sa.Column("latitude", sa.Float(), nullable=False),
        sa.Column("longitude", sa.Float(), nullable=False),
        sa.Column("depth_km", sa.Float(), nullable=True),
        sa.Column("distance_km", sa.Float(), nullable=False),
        sa.Column("url", sa.String(500), nullable=True),
        sa.Column("tsunami", sa.Boolean(), nullable=False),
        sa.Column("fetched_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("event_id", name=op.f("pk_earthquake")),
        schema=SCHEMA,
    )
    op.create_table(
        "quake_fetch",
        sa.Column("feed", sa.String(30), nullable=False),
        sa.Column("fetched_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("feed", name=op.f("pk_quake_fetch")),
        schema=SCHEMA,
    )
    # migration-safety: the table was created a statement ago and is empty
    op.create_index(
        "ix_earthquake_occurred_at", "earthquake", ["occurred_at"], schema=SCHEMA
    )


def downgrade() -> None:
    op.drop_index("ix_earthquake_occurred_at", table_name="earthquake", schema=SCHEMA)
    op.drop_table("earthquake", schema=SCHEMA)
    op.drop_table("quake_fetch", schema=SCHEMA)
