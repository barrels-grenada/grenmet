"""Text and recording link of a lesson (#1890).

Additive only: two nullable columns on ``hr.training_lesson``. The text is written in
the app and kept only in the database. The downgrade refuses while there are texts or recording links.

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
    bind = op.get_bind()
    bind.execute(sa.text("LOCK TABLE hr.training_lesson IN ACCESS EXCLUSIVE MODE"))
    found = {
        "lesson texts": bind.execute(
            sa.text("SELECT count(*) FROM hr.training_lesson WHERE body IS NOT NULL")
        ).scalar_one(),
        "recording links": bind.execute(
            sa.text(
                "SELECT count(*) FROM hr.training_lesson WHERE recording_url IS NOT NULL"
            )
        ).scalar_one(),
    }
    present = [f"{label} {count}" for label, count in found.items() if count]
    if present:
        raise RuntimeError("Downgrade refused. Found: " + "; ".join(present))
    op.drop_column("training_lesson", "body", schema="hr")
    op.drop_column("training_lesson", "recording_url", schema="hr")
