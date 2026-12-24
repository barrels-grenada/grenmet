"""Budget requests: one request for each try (#1894)

Revision ID: budgettries20270115
Revises: passconditions20270115
Create Date: 2027-01-15

Additive columns: empty for the requests that are there.
"""

import sqlalchemy as sa

from alembic import op

revision = "budgettries20270115"
down_revision = "passconditions20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "budget_request",
        sa.Column("client_key", sa.String(255), nullable=True),
        schema="stores",
    )
    op.add_column(
        "budget_request",
        sa.Column("client_hash", sa.String(64), nullable=True),
        schema="stores",
    )
    op.create_check_constraint(
        op.f("budget_request_client_key_check"),
        "budget_request",
        "(client_key IS NULL) = (client_hash IS NULL)",
        schema="stores",
    )
    op.create_unique_constraint(
        # migration-safety: client_key is added above in this transaction, so it is NULL in
        # every row; the table is new and small, so this and the CHECK above are brief.
        "uq_stores_budget_request_client_key",
        "budget_request",
        ["requester_user_id", "client_key"],
        schema="stores",
    )


def downgrade() -> None:
    op.drop_constraint(
        "uq_stores_budget_request_client_key",
        "budget_request",
        schema="stores",
        type_="unique",
    )
    op.drop_constraint(
        op.f("budget_request_client_key_check"),
        "budget_request",
        schema="stores",
        type_="check",
    )
    op.drop_column("budget_request", "client_hash", schema="stores")
    op.drop_column("budget_request", "client_key", schema="stores")
