"""Monitoring: the uptime check history table.

Additive: a new schema and table, no existing row or column changes. One row per
probe of a public target (GMS website, CAP feed), for the QMS availability targets.

Revision ID: monitoringuptime20261229
Revises: hremploymentgrade20261227
"""

import sqlalchemy as sa

from alembic import op

revision = "monitoringuptime20261229"
down_revision = "hremploymentgrade20261227"
branch_labels = None
depends_on = None

SCHEMA = "monitoring"


def upgrade() -> None:
    op.execute(f"CREATE SCHEMA IF NOT EXISTS {SCHEMA}")
    op.create_table(
        "uptime_check",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("target", sa.String(length=40), nullable=False),
        sa.Column("checked_at", sa.DateTime(), nullable=False),
        sa.Column("ok", sa.Boolean(), nullable=False),
        sa.Column("status", sa.SmallInteger(), nullable=True),
        sa.Column("latency_ms", sa.Integer(), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("uptime_check_pkey")),
        schema=SCHEMA,
    )
    op.create_index(
        "uptime_check_target_checked_at",
        "uptime_check",
        ["target", "checked_at"],
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_index(
        "uptime_check_target_checked_at", table_name="uptime_check", schema=SCHEMA
    )
    op.drop_table("uptime_check", schema=SCHEMA)
    op.execute(f"DROP SCHEMA IF EXISTS {SCHEMA}")
