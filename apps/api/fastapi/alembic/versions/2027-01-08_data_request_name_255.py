"""Widen contact_data_request.name to 255.

Signed-in data requests take the account's name (first + last up to 201, or the
username up to 255), which did not fit String(120). Additive widening only.

Revision ID: datareqname20270106
Revises: caplibraryapprove20270107
"""

import sqlalchemy as sa

from alembic import op

revision = "datareqname20270106"
down_revision = "caplibraryapprove20270107"
branch_labels = None
depends_on = None
# Widening varchar(120) to 255 keeps every row and old code keeps working,
# but the safety check treats any type change as a contract step.
CONTRACT = {
    "expand_revision": "aviationmetsettings20261225",
    "contract_after": "2027-01-05",
}


def upgrade() -> None:
    op.alter_column(
        "contact_data_request",
        "name",
        existing_type=sa.String(120),
        type_=sa.String(255),
        existing_nullable=False,
    )


def downgrade() -> None:
    op.alter_column(
        "contact_data_request",
        "name",
        existing_type=sa.String(255),
        type_=sa.String(120),
        existing_nullable=False,
    )
