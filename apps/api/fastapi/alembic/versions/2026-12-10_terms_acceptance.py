"""Record each account's agreement to the Terms and the Privacy Notice (#3419).

Additive only: a new table ``terms_acceptance``, one row per agreement (terms version,
privacy notice version, source and time). No existing table changes. Accounts that
exist today have no row, so they see one "Agree" screen at their next sign-in.
Downgrade drops the table.

Revision ID: termsaccept20261210
Revises: bookingsmembergrants20261211
"""

import sqlalchemy as sa

from alembic import op

revision = "termsaccept20261210"
down_revision = "bookingsmembergrants20261211"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "terms_acceptance",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("terms_version", sa.String(length=20), nullable=False),
        sa.Column("privacy_version", sa.String(length=20), nullable=False),
        sa.Column("source", sa.String(length=20), nullable=False),
        sa.Column("accepted_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["user.id"],
            name=op.f("terms_acceptance_user_id_fkey"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("terms_acceptance_pkey")),
    )
    op.create_index("terms_acceptance_user_id_idx", "terms_acceptance", ["user_id"])


def downgrade() -> None:
    op.drop_index("terms_acceptance_user_id_idx", table_name="terms_acceptance")
    op.drop_table("terms_acceptance")
