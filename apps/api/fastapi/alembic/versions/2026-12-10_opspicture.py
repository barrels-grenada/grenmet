"""Ops picture: one summary row per organisation item, fed by events (#2887).

Additive: a new ``opspicture`` schema with one table. Nothing existing changes.
Hand-written so every constraint and index name is explicit.

Revision ID: opspicture20261210
Revises: sessionconfirmed20261211
"""

import sqlalchemy as sa

from alembic import op

revision = "opspicture20261210"
down_revision = "sessionconfirmed20261211"
branch_labels = None
depends_on = None

SCHEMA = "opspicture"


def upgrade() -> None:
    op.execute(f"CREATE SCHEMA IF NOT EXISTS {SCHEMA}")
    op.create_table(
        "item",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("section", sa.String(40), nullable=False),
        sa.Column("source_id", sa.String(100), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("severity", sa.String(20), nullable=False),
        sa.Column("occurred_at", sa.DateTime(), nullable=False),
        sa.Column("valid_until", sa.DateTime(), nullable=True),
        sa.Column("active", sa.Boolean(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint(
            "organisation_id", "section", "source_id", name="item_source_key"
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "item_read_idx",
        "item",
        ["organisation_id", "active", "section"],
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_index("item_read_idx", table_name="item", schema=SCHEMA)
    op.drop_table("item", schema=SCHEMA)
    op.execute(f"DROP SCHEMA IF EXISTS {SCHEMA}")
