"""Aviation met: the forecasts each Met Office shift owes, as a setting.

Additive: one nullable column on ``settings``. Null means the usual duties.

Revision ID: aviationmetduties20270118
Revises: aviationmettafissue20270117
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "aviationmetduties20270118"
down_revision = "aviationmettafissue20270117"
branch_labels = None
depends_on = None

SCHEMA = "aviationmet"


def upgrade() -> None:
    op.add_column(
        "settings",
        sa.Column("shift_duties", postgresql.JSONB(), nullable=True),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_column("settings", "shift_duties", schema=SCHEMA)
