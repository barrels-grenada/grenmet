"""Email-first sign-up: ``user.email_first_at`` (#3976).

Additive and nullable: the previous release never reads or writes the column, so
the expand needs no contract step. It marks an account created by entering only an
email; such an account is limited until its email is verified, and expires if it
never is. Existing rows stay null and are unaffected.

Revision ID: useremailfirst20261220
Revises: aviationmetamend20261210
"""

import sqlalchemy as sa

from alembic import op

revision = "useremailfirst20261220"
down_revision = "aviationmetamend20261210"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "user",
        sa.Column("email_first_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_user_email_first_at", "user", ["email_first_at"])


def downgrade() -> None:
    op.drop_index("ix_user_email_first_at", table_name="user")
    op.drop_column("user", "email_first_at")
