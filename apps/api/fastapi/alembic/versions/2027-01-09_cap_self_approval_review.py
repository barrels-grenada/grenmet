"""Record self-approved CAP warnings and who reviewed them afterwards.

ADR-0023 amendment (2026-12-20): the author may approve their own warning when the
CAP approval policy allows it, publishing is not delayed, and a colleague marks the
warning reviewed later. Adds ``cap.alert.self_approved`` (default false) and the
nullable ``reviewed_by_user_id`` and ``reviewed_at``. Additive: the previous release
ignores the columns.

The ``cap`` approval policy is also set to allow self-approval for GMS. That is what
the desk already did (the flag was stored and never read), so nobody gains or loses
the ability; a missing row is created. The policy page changes it afterwards.

Revision ID: capselfapproval20270109
Revises: datareqname20270106
"""

import sqlalchemy as sa

from alembic import op

revision = "capselfapproval20270109"
down_revision = "datareqname20270106"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "alert",
        sa.Column(
            "self_approved",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
        schema="cap",
    )
    op.add_column(
        "alert",
        sa.Column("reviewed_by_user_id", sa.Uuid(), nullable=True),
        schema="cap",
    )
    op.add_column(
        "alert",
        sa.Column("reviewed_at", sa.DateTime(), nullable=True),
        schema="cap",
    )
    op.create_foreign_key(
        # migration-safety: brand-new column, NULL on every row, so validating scans nothing; cap.alert is small.
        "fk_cap_alert_reviewed_by_user_id",
        "alert",
        "user",
        ["reviewed_by_user_id"],
        ["id"],
        source_schema="cap",
    )
    op.execute(
        sa.text(
            """
            INSERT INTO approval_policy (key, allow_self_approval, require_distinct_approvers)
            VALUES ('cap', true, true)
            ON CONFLICT (key) DO UPDATE SET allow_self_approval = true
            """
        )
    )


def downgrade() -> None:
    op.drop_constraint(
        "fk_cap_alert_reviewed_by_user_id", "alert", schema="cap", type_="foreignkey"
    )
    op.drop_column("alert", "reviewed_at", schema="cap")
    op.drop_column("alert", "reviewed_by_user_id", schema="cap")
    op.drop_column("alert", "self_approved", schema="cap")
