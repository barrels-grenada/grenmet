"""Requests to join an organisation (Barrels one sign-in, step 3).

Additive: one new table in the existing ``org`` schema.

Revision ID: orgjoinrequest20270116
Revises: hrtrainingchecks20270115
"""

import sqlalchemy as sa

from alembic import op

revision = "orgjoinrequest20270116"
down_revision = "hrtrainingchecks20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "join_request",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=True),
        sa.Column("typed_name", sa.String(120), nullable=False),
        sa.Column("app_key", sa.String(50), nullable=True),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("decided_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("decided_at", sa.DateTime(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["decided_by_user_id"], ["user.id"], ondelete="SET NULL"
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'accepted', 'declined', 'withdrawn')", name="status"
        ),
        schema="org",
    )
    op.create_index(
        "ix_org_join_request_org_status",
        "join_request",
        ["organisation_id", "status"],
        schema="org",
    )
    op.create_index(
        "ix_org_join_request_user", "join_request", ["user_id"], schema="org"
    )
    op.create_index(
        "ix_org_join_request_decided_by",
        "join_request",
        ["decided_by_user_id"],
        schema="org",
    )


def downgrade() -> None:
    op.drop_table("join_request", schema="org")
