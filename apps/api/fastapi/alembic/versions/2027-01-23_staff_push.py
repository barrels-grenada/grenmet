"""Staff browser alerts.

Revision ID: staffpush20270123
Revises: signalcmsaccess20270122
"""

import sqlalchemy as sa

from alembic import op

revision = "staffpush20270123"
down_revision = "signalcmsaccess20270122"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.create_table(
        "staff_push_subscription",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "user_id",
            sa.Uuid(),
            sa.ForeignKey("user.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("browser_id", sa.Uuid(), nullable=False),
        sa.Column("endpoint", sa.Text(), nullable=False, unique=True),
        sa.Column("p256dh", sa.String(255), nullable=False),
        sa.Column("auth", sa.String(255), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("last_success_at", sa.DateTime()),
        sa.Column("failure_count", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column(
        "notification_preference",
        sa.Column(
            "push_enabled", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
    )
    op.add_column("notification_delivery", sa.Column("device_id", sa.Uuid()))


def downgrade() -> None:
    # Older workers assume every remaining delivery is email.
    op.execute("DELETE FROM notification_delivery WHERE channel = 'push'")
    op.drop_column("notification_delivery", "device_id")
    op.drop_column("notification_preference", "push_enabled")
    op.drop_table("staff_push_subscription")
