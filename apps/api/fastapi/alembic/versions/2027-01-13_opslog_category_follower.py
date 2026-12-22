"""Members who follow a category in an operations log (#1875).

Revision ID: opslogfollow20270113
Revises: hrprofilephotoremove20270112
"""

import sqlalchemy as sa

from alembic import op

revision = "opslogfollow20270113"
down_revision = "hrprofilephotoremove20270112"
branch_labels = None
depends_on = None

SCHEMA = "opslog"


def upgrade() -> None:
    op.create_table(
        "category_follower",
        sa.Column("category_id", sa.String(100), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint(
            "category_id", "user_id", name=op.f("category_follower_pkey")
        ),
        sa.ForeignKeyConstraint(
            ["category_id"],
            ["opslog.category.id"],
            name=op.f("category_follower_category_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("category_follower_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        schema=SCHEMA,
    )
    op.create_index(
        op.f("opslog_category_follower_organisation_id_idx"),
        "category_follower",
        ["organisation_id"],
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_table("category_follower", schema=SCHEMA)
