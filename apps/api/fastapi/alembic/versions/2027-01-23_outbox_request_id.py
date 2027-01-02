"""Keep the ID of the request or job that queued an outbox row.

Revision ID: outboxrequestid20270123
Revises: signalcmsaccess20270122
"""

import sqlalchemy as sa

from alembic import op

revision = "outboxrequestid20270123"
down_revision = "signalcmsaccess20270122"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "outbox",
        sa.Column("request_id", sa.String(64), nullable=True),
        schema="platform",
    )


def downgrade() -> None:
    op.drop_column("outbox", "request_id", schema="platform")
