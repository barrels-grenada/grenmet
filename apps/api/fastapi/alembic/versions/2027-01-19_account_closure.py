"""Closed accounts that can be restored for a time (#5140).

Additive: one new table. Nothing is written to it while the ``account-restore``
switch is off.

Revision ID: accountclosure20270119
Revises: orgjoinrequest20270116
"""

import sqlalchemy as sa

from alembic import op

revision = "accountclosure20270119"
down_revision = "woannounced20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "account_closure",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("closed_at", sa.DateTime(), nullable=False),
        sa.Column("wipe_at", sa.DateTime(), nullable=False),
        sa.Column("erase_business_contacts", sa.Boolean(), nullable=False),
        sa.Column("reminder_sent_at", sa.DateTime(), nullable=True),
        sa.Column("ended_at", sa.DateTime(), nullable=True),
        sa.Column("outcome", sa.String(20), nullable=True),
        sa.Column("kept_authenticator", sa.String(64), nullable=True),
        sa.Column("paused", sa.JSON(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"]),
        sa.CheckConstraint(
            "(ended_at IS NULL AND outcome IS NULL) OR "
            "(ended_at IS NOT NULL AND outcome IN ('restored', 'wiped'))",
            name="ended",
        ),
    )
    op.create_index(
        "uq_account_closure_open",
        "account_closure",
        ["user_id"],
        unique=True,
        postgresql_where=sa.text("ended_at IS NULL"),
    )
    op.create_index("ix_account_closure_user_id", "account_closure", ["user_id"])
    op.create_index(
        "ix_account_closure_due",
        "account_closure",
        ["wipe_at"],
        postgresql_where=sa.text("ended_at IS NULL"),
    )


def downgrade() -> None:
    # First, so that nobody closes an account between the look and the drop.
    op.execute("LOCK TABLE account_closure IN ACCESS EXCLUSIVE MODE")
    # The only record of when a closed account is wiped, and of what a restore opens.
    waiting = sa.text("SELECT 1 FROM account_closure WHERE ended_at IS NULL LIMIT 1")
    if op.get_bind().execute(waiting).first():
        raise RuntimeError(
            "account_closure has closed accounts that wait for a restore or a wipe; "
            "restore or delete them before downgrading"
        )
    op.drop_table("account_closure")
