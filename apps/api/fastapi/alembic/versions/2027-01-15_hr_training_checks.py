"""Check questions of a lesson and their results (#1890).

Additive only: one JSON column with an empty default on ``hr.training_lesson`` and one
new table. The downgrade refuses while there are questions or results.

Revision ID: hrtrainingchecks20270115
Revises: hrtraininglessontext20270115
"""

import sqlalchemy as sa

from alembic import op

revision = "hrtrainingchecks20270115"
down_revision = "hrtraininglessontext20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "training_lesson",
        sa.Column("questions", sa.JSON(), server_default="[]", nullable=False),
        schema="hr",
    )
    op.create_table(
        "training_check_result",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("lesson_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("correct", sa.Integer(), nullable=False),
        sa.Column("total", sa.Integer(), nullable=False),
        sa.Column("questions_version", sa.String(64), nullable=False),
        sa.Column("taken_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint(
            "total > 0 AND correct BETWEEN 0 AND total",
            name="ck_training_check_result_correct",
        ),
        sa.ForeignKeyConstraint(["lesson_id"], ["hr.training_lesson.id"]),
        sa.ForeignKeyConstraint(["organisation_id"], ["hr.organisation.id"]),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"]),
        sa.PrimaryKeyConstraint("id"),
        schema="hr",
    )
    op.create_index(
        "ix_training_check_result_lesson_user",
        "training_check_result",
        ["lesson_id", "user_id"],
        schema="hr",
    )
    for column in ("organisation_id", "user_id"):
        op.create_index(
            f"hr_training_check_result_{column}_idx",
            "training_check_result",
            [column],
            schema="hr",
        )


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(
        sa.text(
            "LOCK TABLE hr.training_lesson, hr.training_check_result IN ACCESS EXCLUSIVE MODE"
        )
    )
    found = {
        "check results": bind.execute(
            sa.text("SELECT count(*) FROM hr.training_check_result")
        ).scalar_one(),
        "questions": bind.execute(
            sa.text(
                "SELECT coalesce(sum(json_array_length(questions)), 0) FROM hr.training_lesson"
            )
        ).scalar_one(),
    }
    present = [f"{label} {count}" for label, count in found.items() if count]
    if present:
        raise RuntimeError("Downgrade refused. Found: " + "; ".join(present))
    op.drop_table("training_check_result", schema="hr")
    op.drop_column("training_lesson", "questions", schema="hr")
