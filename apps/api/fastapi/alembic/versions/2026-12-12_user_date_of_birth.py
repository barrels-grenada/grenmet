"""Optional date of birth and the once-set marker on the account (#3425, ADR-0085).

Additive: two columns on ``user``. ``date_of_birth`` is null for every existing
account (which means the kid-safe defaults); ``date_of_birth_ever_set`` is false.

Revision ID: userdob20261212
Revises: aviationmet20261209
"""

import sqlalchemy as sa

from alembic import op

revision = "userdob20261212"
down_revision = "aviationmet20261209"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("user", sa.Column("date_of_birth", sa.Date(), nullable=True))
    op.add_column(
        "user",
        sa.Column(
            "date_of_birth_ever_set",
            sa.Boolean(),
            server_default="false",
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("user", "date_of_birth_ever_set")
    op.drop_column("user", "date_of_birth")
