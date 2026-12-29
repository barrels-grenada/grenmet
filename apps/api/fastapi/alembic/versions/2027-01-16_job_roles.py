"""Roles that a job suggests, and which grants came from one (ADR-0055).

Revision ID: jobroles20270116
Revises: carparkschema20270115
"""

import sqlalchemy as sa

from alembic import op

revision = "jobroles20270116"
down_revision = "carparkschema20270115"
branch_labels = None
depends_on = None

LIVE = sa.text("retired_at IS NULL")


def upgrade() -> None:
    op.create_table(
        "grade_role_template",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("grade_id", sa.String(120), nullable=False),
        sa.Column("role_id", sa.Uuid(), nullable=True),
        sa.Column("membership_role_key", sa.String(60), nullable=True),
        sa.Column("includes_grade_id", sa.String(120), nullable=True),
        sa.Column("ask_first", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("retired_at", sa.DateTime(), nullable=True),
        sa.CheckConstraint(
            "num_nonnulls(role_id, membership_role_key, includes_grade_id) = 1",
            name=op.f("grade_role_template_one_role_check"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("grade_role_template_pkey")),
        sa.ForeignKeyConstraint(
            ["grade_id"],
            ["hr.grade.id"],
            name=op.f("grade_role_template_grade_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["includes_grade_id"],
            ["hr.grade.id"],
            name=op.f("grade_role_template_includes_grade_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["role_id"],
            ["role.id"],
            name=op.f("grade_role_template_role_id_fkey"),
            ondelete="CASCADE",
        ),
    )
    op.create_index(
        op.f("grade_role_template_grade_id_idx"), "grade_role_template", ["grade_id"]
    )
    op.create_index(
        op.f("grade_role_template_role_id_idx"), "grade_role_template", ["role_id"]
    )
    op.create_index(
        op.f("grade_role_template_includes_grade_id_idx"),
        "grade_role_template",
        ["includes_grade_id"],
    )
    op.create_index(
        "uq_grade_role_template_includes",
        "grade_role_template",
        ["grade_id", "includes_grade_id"],
        unique=True,
        postgresql_where=LIVE,
    )
    op.create_index(
        "uq_grade_role_template_role",
        "grade_role_template",
        ["grade_id", "role_id"],
        unique=True,
        postgresql_where=LIVE,
    )
    op.create_index(
        "uq_grade_role_template_membership_role",
        "grade_role_template",
        ["grade_id", "membership_role_key"],
        unique=True,
        postgresql_where=LIVE,
    )
    op.add_column(
        "user_role_assignment",
        sa.Column("grade_template_id", sa.Uuid(), nullable=True),
    )


def downgrade() -> None:
    if op.get_bind().scalar(
        sa.text(
            "SELECT EXISTS (SELECT 1 FROM grade_role_template) OR EXISTS "
            "(SELECT 1 FROM user_role_assignment WHERE grade_template_id IS NOT NULL)"
        )
    ):
        raise RuntimeError(
            "Job role data exists. Keep the schema and roll back the API."
        )
    op.drop_column("user_role_assignment", "grade_template_id")
    op.drop_table("grade_role_template")
