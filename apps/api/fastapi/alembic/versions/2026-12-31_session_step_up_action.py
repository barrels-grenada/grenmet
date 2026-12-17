"""Session step-up action: the stamp names what the person approved (#4247).

Additive: one nullable column on ``session``. ``step_up_action`` is ``view_pay`` or
``other_admin`` when the step-up named an action, and NULL for a stamp that named none
(every existing row), which keeps its session-wide scope.

Revision ID: stepupaction20261231
Revises: forecastreference20261231
"""

import sqlalchemy as sa

from alembic import op

revision = "stepupaction20261231"
down_revision = "forecastreference20261231"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "session",
        sa.Column("step_up_action", sa.String(length=20), nullable=True),
        if_not_exists=True,
    )


def downgrade() -> None:
    op.drop_column("session", "step_up_action", if_exists=True)
