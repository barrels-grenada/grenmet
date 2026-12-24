"""Add the list of offices to tell of a warning to the CAP settings (#4104).

Additive: one JSON column that starts as an empty list. The Meteorological Service
fills the list in on the warning desk; no office is seeded here.

Revision ID: capofficestotell20270115
Revises: fleet20270114
"""

import sqlalchemy as sa

from alembic import op

revision = "capofficestotell20270115"
down_revision = "fleet20270114"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "settings",
        sa.Column(
            "offices_to_tell", sa.JSON(), nullable=False, server_default=sa.text("'[]'")
        ),
        schema="cap",
    )


def downgrade() -> None:
    op.drop_column("settings", "offices_to_tell", schema="cap")
