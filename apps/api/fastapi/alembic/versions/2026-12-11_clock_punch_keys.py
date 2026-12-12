"""Keep every idempotency key that receives a punch result (#3351).

``hr.clock_punch.idempotency_key`` holds one key per punch, so a second key sent
inside the double-scan window answered the punch but was not retained, and a retry
of it after the window recorded a new punch. This adds ``hr.clock_punch_key`` (one
row per key, unique on (user_id, key)) and copies the keys already stored. The old
column stays for now (an older API still writes it while a deploy rolls) and is read
as a fallback; dropping it is a later contract step.

Additive and re-runnable: the table is created only when missing, the backfill skips
keys already copied, and the new table is empty of traffic until the code ships.

Revision ID: clockkeys20261211
Revises: clockidem20261210
"""

import sqlalchemy as sa

from alembic import op

revision = "clockkeys20261211"
down_revision = "clockidem20261210"
branch_labels = None
depends_on = None

_BACKFILL = """
INSERT INTO hr.clock_punch_key (id, punch_id, user_id, key, created_at)
SELECT gen_random_uuid(), p.id, p.user_id, p.idempotency_key, p.created_at
FROM hr.clock_punch p
WHERE p.idempotency_key IS NOT NULL
ON CONFLICT (user_id, key) DO NOTHING
"""


def upgrade() -> None:
    if not sa.inspect(op.get_bind()).has_table("clock_punch_key", schema="hr"):
        op.create_table(
            "clock_punch_key",
            sa.Column("id", sa.Uuid(), nullable=False),
            sa.Column("punch_id", sa.Uuid(), nullable=False),
            sa.Column("user_id", sa.Uuid(), nullable=False),
            sa.Column("key", sa.String(length=100), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(
                ["punch_id"], ["hr.clock_punch.id"], ondelete="CASCADE"
            ),
            sa.ForeignKeyConstraint(["user_id"], ["user.id"]),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint(
                "user_id", "key", name="uq_hr_clock_punch_key_user_key"
            ),
            schema="hr",
        )
        op.create_index(
            "hr_clock_punch_key_punch_id_idx",
            "clock_punch_key",
            ["punch_id"],
            schema="hr",
        )
        op.create_index(
            "ix_hr_clock_punch_key_created_at",
            "clock_punch_key",
            ["created_at"],
            schema="hr",
        )
    op.execute(_BACKFILL)  # migration-safety: no destructive ops


def downgrade() -> None:
    op.drop_table("clock_punch_key", schema="hr")
