"""Bind push agents to a purpose and record cancellation and backlog (#1314, #4652).

Revision ID: orgpushpurpose20261223
Revises: sessionbrowser20270117
"""

import sqlalchemy as sa

from alembic import op

revision = "orgpushpurpose20261223"
down_revision = "sessionbrowser20270117"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("push_agent_pairing_code", "push_agent_device"):
        op.add_column(
            table, sa.Column("purpose", sa.String(40), nullable=True), schema="org"
        )
        op.add_column(
            table, sa.Column("binding_id", sa.Text(), nullable=True), schema="org"
        )
    op.add_column(
        "push_agent_pairing_code",
        sa.Column("cancelled_at", sa.DateTime(), nullable=True),
        schema="org",
    )
    op.add_column(
        "push_agent_device",
        sa.Column("last_upload_at", sa.DateTime(), nullable=True),
        schema="org",
    )
    op.add_column(
        "push_agent_device",
        sa.Column("pending_count", sa.Integer(), nullable=True),
        schema="org",
    )
    op.add_column(
        "push_agent_device",
        sa.Column("oldest_pending_at", sa.DateTime(), nullable=True),
        schema="org",
    )


def downgrade() -> None:
    op.execute(
        "LOCK TABLE org.push_agent_pairing_code, org.push_agent_device "
        "IN ACCESS EXCLUSIVE MODE"
    )
    op.execute(
        "UPDATE org.push_agent_pairing_code "
        "SET expires_at = now() AT TIME ZONE 'UTC' "
        "WHERE (purpose IS NOT NULL OR binding_id IS NOT NULL) AND used_at IS NULL "
        "AND expires_at > now() AT TIME ZONE 'UTC'"
    )
    op.execute(
        "UPDATE org.push_agent_device SET revoked_at = now() AT TIME ZONE 'UTC' "
        "WHERE (purpose IS NOT NULL OR binding_id IS NOT NULL) AND revoked_at IS NULL"
    )
    op.drop_column("push_agent_device", "oldest_pending_at", schema="org")
    op.drop_column("push_agent_device", "pending_count", schema="org")
    op.drop_column("push_agent_device", "last_upload_at", schema="org")
    op.drop_column("push_agent_pairing_code", "cancelled_at", schema="org")
    for table in ("push_agent_device", "push_agent_pairing_code"):
        op.drop_column(table, "binding_id", schema="org")
        op.drop_column(table, "purpose", schema="org")
