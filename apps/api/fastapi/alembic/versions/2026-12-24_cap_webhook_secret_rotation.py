"""CAP webhook secret rotation: a previous secret that stays valid for an overlap (#3396).

Additive and nullable: existing rows have no previous secret and sign exactly as before.

Revision ID: capwebhookrotation20261224
Revises: eventsscanfollowups20261223
"""

import sqlalchemy as sa

from alembic import op

revision = "capwebhookrotation20261224"
down_revision = "eventsscanfollowups20261223"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "webhook",
        sa.Column("previous_secret_ref", sa.String(length=255), nullable=True),
        schema="cap",
    )
    op.add_column(
        "webhook",
        sa.Column(
            "previous_secret_expires_at", sa.DateTime(timezone=True), nullable=True
        ),
        schema="cap",
    )


def downgrade() -> None:
    op.drop_column("webhook", "previous_secret_expires_at", schema="cap")
    op.drop_column("webhook", "previous_secret_ref", schema="cap")
