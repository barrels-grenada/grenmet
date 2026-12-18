"""On-site push agents: pairing codes and devices (#1314).

Additive. Creates ``org.push_agent_pairing_code`` (hashed one-time codes with
expiry and use) and ``org.push_agent_device`` (hashed device tokens, heartbeat,
expiry and revocation). No data is seeded.

Revision ID: orgpushagents20261217
Revises: naturalevent20270101, timesheetreviewsplits20261224
"""

import sqlalchemy as sa

from alembic import op

revision = "orgpushagents20261217"
down_revision = ("naturalevent20270101", "timesheetreviewsplits20261224")
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "push_agent_pairing_code",
        sa.Column("id", sa.String(100), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("label", sa.String(120), nullable=False),
        sa.Column("code_hash", sa.String(64), nullable=False),
        sa.Column("created_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
        sa.Column("used_at", sa.DateTime(), nullable=True),
        sa.Column("device_id", sa.String(100), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("push_agent_pairing_code_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["created_by_user_id"],
            ["user.id"],
            name=op.f("push_agent_pairing_code_created_by_user_id_fkey"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("push_agent_pairing_code_pkey")),
        sa.UniqueConstraint(
            "code_hash", name=op.f("push_agent_pairing_code_code_hash_key")
        ),
        schema="org",
    )
    op.create_index(
        "push_agent_pairing_code_organisation_id_idx",
        "push_agent_pairing_code",
        ["organisation_id"],
        schema="org",
    )
    op.create_table(
        "push_agent_device",
        sa.Column("id", sa.String(100), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("label", sa.String(120), nullable=False),
        sa.Column("token_prefix", sa.String(8), nullable=False),
        sa.Column("token_hash", sa.String(64), nullable=False),
        sa.Column("pairing_code_id", sa.String(100), nullable=True),
        sa.Column("paired_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("agent_version", sa.String(40), nullable=True),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
        sa.Column("last_heartbeat_at", sa.DateTime(), nullable=True),
        sa.Column("revoked_at", sa.DateTime(), nullable=True),
        sa.Column("revoked_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("push_agent_device_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["pairing_code_id"],
            ["org.push_agent_pairing_code.id"],
            name=op.f("push_agent_device_pairing_code_id_fkey"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["paired_by_user_id"],
            ["user.id"],
            name=op.f("push_agent_device_paired_by_user_id_fkey"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["revoked_by_user_id"],
            ["user.id"],
            name=op.f("push_agent_device_revoked_by_user_id_fkey"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("push_agent_device_pkey")),
        sa.UniqueConstraint(
            "token_hash", name=op.f("push_agent_device_token_hash_key")
        ),
        schema="org",
    )
    op.create_index(
        "push_agent_device_organisation_id_idx",
        "push_agent_device",
        ["organisation_id"],
        schema="org",
    )


def downgrade() -> None:
    op.drop_index(
        "push_agent_device_organisation_id_idx",
        table_name="push_agent_device",
        schema="org",
    )
    op.drop_table("push_agent_device", schema="org")
    op.drop_index(
        "push_agent_pairing_code_organisation_id_idx",
        table_name="push_agent_pairing_code",
        schema="org",
    )
    op.drop_table("push_agent_pairing_code", schema="org")
