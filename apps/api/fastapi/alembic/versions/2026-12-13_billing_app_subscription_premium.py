"""Premium flag on app subscriptions (#2898, Bookings Premium add-on).

Additive: ``billing.app_subscription.premium`` (boolean, default false). It records
whether the Stripe subscription carries the Premium add-on, so Bookings can gate the
new Premium features (text and WhatsApp reminders, full branding, locations,
marketing) without calling Stripe. Every existing row is not Premium.

Revision ID: billingapppremium20261213
Revises: opspicture20261210
"""

import sqlalchemy as sa

from alembic import op

revision = "billingapppremium20261213"
down_revision = "opspicture20261210"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column(
        "app_subscription",
        sa.Column("premium", sa.Boolean(), nullable=False, server_default=sa.false()),
        schema="billing",
    )


def downgrade() -> None:
    op.drop_column("app_subscription", "premium", schema="billing")
