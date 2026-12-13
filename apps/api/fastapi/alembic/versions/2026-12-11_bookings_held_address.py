"""Bookings: hold a released public address for 90 days (#3619).

One new table, ``bookings.held_address``: the address, the organisation that released
it and when the hold ends. Additive; the downgrade drops only this table.

Revision ID: bookingsheldaddress20261211
Revises: billingboughtlogins20261215
"""

import sqlalchemy as sa

from alembic import op

revision = "bookingsheldaddress20261211"
down_revision = "billingboughtlogins20261215"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "held_address",
        sa.Column("slug", sa.String(60), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("held_until", sa.DateTime(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name="held_address_organisation_id_fkey",
        ),
        sa.PrimaryKeyConstraint("slug", name="held_address_pkey"),
        schema="bookings",
    )
    op.create_index(
        "bookings_held_address_organisation_id_idx",
        "held_address",
        ["organisation_id"],
        schema="bookings",
    )


def downgrade() -> None:
    op.drop_index(
        "bookings_held_address_organisation_id_idx",
        table_name="held_address",
        schema="bookings",
    )
    op.drop_table("held_address", schema="bookings")
