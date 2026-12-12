"""Bookings plan price follows the price list: XCD 30 to XCD 20 (#2898).

Data only, no schema change. The ``bookings-monthly`` XCD row was seeded at 3000
(the old flat price, ``billingappsubs20261122``); the price list
(``src/billing/bookings_pricing.py``, ADR-0065 amendment) now bases the plan at 2000.
Only a row still holding the old seed moves; any other amount is left as it is, and
no row is created. It writes no subscription and no Stripe id: running subscriptions
keep their Stripe price until the owner moves them after the 14-day notice
(``docs/operations/bookings-pricing-runbook.md``).

Revision ID: bookingsplanprice20261212
Revises: preferredname20261212
"""

from alembic import op

revision = "bookingsplanprice20261212"
down_revision = "preferredname20261212"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "UPDATE billing.plan_price SET amount_minor = 2000 "
        "WHERE plan_key = 'bookings-monthly' AND currency = 'XCD' "
        "AND amount_minor = 3000"
    )


def downgrade() -> None:
    op.execute(
        "UPDATE billing.plan_price SET amount_minor = 3000 "
        "WHERE plan_key = 'bookings-monthly' AND currency = 'XCD' "
        "AND amount_minor = 2000"
    )
