"""Budget requests: who can take the next step (#1894)

Revision ID: budgetsigners20270115
Revises: budgettries20270115
Create Date: 2027-01-15

An additive column, and the text of the seven seeded budget roles where nobody changed it.
"""

import sqlalchemy as sa

from alembic import op

revision = "budgetsigners20270115"
down_revision = "budgettries20270115"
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
    # At most seven rows, each found by its name and its exact text.
    _describe(before=_PREFIX, after="")  # migration-safety: no destructive ops


def downgrade() -> None:
    _describe(before="", after=_PREFIX)
    op.drop_column("budget_request", "nobody_since", schema="stores")
