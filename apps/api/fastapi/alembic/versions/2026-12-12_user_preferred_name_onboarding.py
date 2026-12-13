"""Preferred name and onboarding skip state on the account (#3427).

Additive: two nullable columns on ``user``. Every existing account has neither.
``preferred_name`` is what the account app greets the person by. ``onboarding_skipped_at``
records that the person skipped the profile set-up, so it stays skipped on every
device (the account app keeps a cookie only as a fallback while signed out).

Revision ID: preferredname20261212
Revises: bookingsheldaddress20261211
"""

import sqlalchemy as sa

from alembic import op

revision = "preferredname20261212"
down_revision = "bookingsheldaddress20261211"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("user", sa.Column("preferred_name", sa.String(100), nullable=True))
    op.add_column(
        "user",
        sa.Column("onboarding_skipped_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("user", "onboarding_skipped_at")
    op.drop_column("user", "preferred_name")
