"""The browser a session is in, so "Sign out" ends everything opened there (ADR-0086).

Additive: one nullable column on ``session``. Existing rows keep NULL and are found by
their sign-in time, as before.

Revision ID: sessionbrowser20270117
Revises: orgjoinrequest20270116
"""

import sqlalchemy as sa

from alembic import op

revision = "sessionbrowser20270117"
down_revision = "orgjoinrequest20270116"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "session",
        sa.Column("browser_id", sa.Uuid(), nullable=True),
        if_not_exists=True,
    )


def downgrade() -> None:
    op.drop_column("session", "browser_id", if_exists=True)
