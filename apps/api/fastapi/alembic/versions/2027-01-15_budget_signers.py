"""Budget requests: who can sign, and one request for each try (#1894)

Revision ID: budgetsigners20270115
Revises: passconditions20270115
Create Date: 2027-01-15

Additive columns, and the text of the seven seeded budget roles where nobody changed it.
"""

import sqlalchemy as sa

from alembic import op

revision = "budgetsigners20270115"
down_revision = "passconditions20270115"
branch_labels = None
depends_on = None

_PREFIX = "Not in use yet. "
#: The descriptions the roles were created with, without the first sentence.
_ROLES = {
    "stores-budget-requester": "Asks for budget items for own department",
    "stores-budget-manager": "Signs the department manager step of budget requests",
    "stores-budget-director": "Signs the director step of budget requests",
    "stores-budget-general-manager": "Signs the general manager step of budget requests",
    "stores-budget-accounts": "Accounts office: takes over approved budget requests",
    "stores-budget-deputy": "Deputy who signs the last budget step when its holder asks",
    "stores-budget-deputy-admin": "Names the budget deputy of the organisation",
}


def _describe(*, before: str, after: str) -> None:
    role = sa.table("role", sa.column("name"), sa.column("description"))
    for name, text in _ROLES.items():
        op.execute(
            role.update()
            .where(role.c.name == name, role.c.description == before + text)
            .values(description=after + text)
        )


def upgrade() -> None:
    op.add_column(
        "budget_request",
        sa.Column("nobody_since", sa.DateTime(), nullable=True),
        schema="stores",
    )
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
        "uq_stores_budget_request_client_key",
        "budget_request",
        ["requester_user_id", "client_key"],
        schema="stores",
    )
    op.add_column(
        "budget_deputy",
        sa.Column("can_sign", sa.Boolean(), server_default=sa.true(), nullable=False),
        schema="stores",
    )
    op.add_column(
        "budget_deputy",
        sa.Column("can_sign_changed_at", sa.DateTime(), nullable=True),
        schema="stores",
    )
    _describe(before=_PREFIX, after="")


def downgrade() -> None:
    _describe(before="", after=_PREFIX)
    op.drop_column("budget_deputy", "can_sign_changed_at", schema="stores")
    op.drop_column("budget_deputy", "can_sign", schema="stores")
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
    op.drop_column("budget_request", "nobody_since", schema="stores")
