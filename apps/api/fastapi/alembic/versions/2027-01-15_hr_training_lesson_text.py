"""Text and recording link of a lesson (#1890).

Additive only: two nullable columns on ``hr.training_lesson``. The text is written in
the app and kept only in the database. The downgrade drops both columns with what was
written in them.

Revision ID: hrtraininglessontext20270115
Revises: hrtraininglessonkeys20270115
"""

import sqlalchemy as sa

from alembic import op

revision = "hrtraininglessontext20270115"
down_revision = "hrtraininglessonkeys20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "training_lesson",
        sa.Column("recording_url", sa.String(2000), nullable=True),
        schema="hr",
    )
    op.add_column(
        "training_lesson", sa.Column("body", sa.Text(), nullable=True), schema="hr"
    )


def downgrade() -> None:
    op.drop_column("training_lesson", "body", schema="hr")
    op.drop_column("training_lesson", "recording_url", schema="hr")
