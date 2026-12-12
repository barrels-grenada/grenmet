"""The person's own postal address on the account (#3427, onboarding).

Additive: four nullable columns on ``user``. Every existing account has none. The
country is always Grenada and is not stored. This is the address the person gives
the Barrels account; the HR employee address (``hr.user_address``) is separate.

Revision ID: useraddress20261212
Revises: capactionsplits20261211
"""

import sqlalchemy as sa

from alembic import op

revision = "useraddress20261212"
down_revision = "capactionsplits20261211"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("user", sa.Column("address_line_1", sa.String(255), nullable=True))
    op.add_column("user", sa.Column("address_line_2", sa.String(255), nullable=True))
    op.add_column("user", sa.Column("address_town", sa.String(100), nullable=True))
    op.add_column("user", sa.Column("address_parish", sa.String(24), nullable=True))


def downgrade() -> None:
    op.drop_column("user", "address_parish")
    op.drop_column("user", "address_town")
    op.drop_column("user", "address_line_2")
    op.drop_column("user", "address_line_1")
