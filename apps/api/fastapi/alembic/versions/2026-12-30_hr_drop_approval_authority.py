"""HR: drop the unused approval_authority table (#4178).

Destructive but lossless in effect: the can_approve_* flags were deprecated in
#3244 (released in v1.25.0), are read by no approval (permission keys and named
approvers decide), and writes to them have been ignored since. The only data in
the table is those never-read flags. The downgrade recreates the empty table.

The expand for this contract is code only: #3244 (v1.25.0) deprecated the fields and
read none for any decision, and #4177 removed the model and every read and write
(merged 16 Dec 2026, released in v1.27.0). Neither shipped a migration, so the
filename-dated ``hr_setup_key_splits`` revision (2026-12-11) stands in for the 7-day
gate. The earliest day this may merge is 2026-12-23, seven days after #4177.

Revision ID: hrdropapprovalauthority20261230
Revises: aviationmetsettings20261225
"""

import sqlalchemy as sa

from alembic import op

revision = "hrdropapprovalauthority20261230"
down_revision = "aviationmetsettings20261225"
branch_labels = None
depends_on = None
CONTRACT = {"expand_revision": "hrsetupsplits20261211", "contract_after": "2026-12-23"}


def upgrade() -> None:
    op.drop_index(
        "hr_approval_authority_user_id_idx",
        table_name="approval_authority",
        schema="hr",
    )
    op.drop_table("approval_authority", schema="hr")


def downgrade() -> None:
    op.create_table(
        "approval_authority",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("can_approve_leave", sa.Boolean(), nullable=False),
        sa.Column("can_approve_shift_swap", sa.Boolean(), nullable=False),
        sa.Column("can_approve_timesheets", sa.Boolean(), nullable=False),
        sa.Column("can_approve_absentee_reports", sa.Boolean(), nullable=False),
        sa.Column("can_approve_parking", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        schema="hr",
    )
    op.create_index(
        "hr_approval_authority_user_id_idx",
        "approval_authority",
        ["user_id"],
        unique=True,
        schema="hr",
    )
