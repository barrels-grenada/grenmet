"""Queue deleted accounts for erasure from PostHog (ADR-0075).

Revision ID: posthogerasure20270123
Revises: signalcmsaccess20270122
"""

import sqlalchemy as sa

from alembic import op

revision = "posthogerasure20270123"
down_revision = "signalcmsaccess20270122"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "account_erasure",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("requested_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("user_id", name=op.f("account_erasure_pkey")),
        schema="analytics",
    )


def downgrade() -> None:
    op.drop_table("account_erasure", schema="analytics")
