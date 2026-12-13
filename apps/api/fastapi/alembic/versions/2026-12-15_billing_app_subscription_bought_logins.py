"""Bought staff logins on app subscriptions (#3460, Bookings pricing).

Additive: ``billing.app_subscription.bought_logins`` (nullable integer, at least 1).
Written at Bookings checkout (the staff logins the business chose) and by the seat
sync (active staff logins). Null on every existing row and on plans without seats, so
nothing existing changes (grandfathered).

Revision ID: billingboughtlogins20261215
Revises: wxsystemsplits20261214
"""

import sqlalchemy as sa

from alembic import op

revision = "billingboughtlogins20261215"
down_revision = "wxsystemsplits20261214"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column(
        "app_subscription",
        sa.Column("bought_logins", sa.Integer(), nullable=True),
        schema="billing",
    )
    # op.f() keeps the migration and the model on the same database name.
    op.create_check_constraint(
        op.f("app_subscription_bought_logins_min_check"),
        "app_subscription",
        "bought_logins IS NULL OR bought_logins >= 1",
        schema="billing",
    )


def downgrade() -> None:
    op.drop_constraint(
        op.f("app_subscription_bought_logins_min_check"),
        "app_subscription",
        schema="billing",
        type_="check",
    )
    op.drop_column("app_subscription", "bought_logins", schema="billing")
