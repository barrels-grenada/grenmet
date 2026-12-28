"""Lessons that colleagues teach each other: paths and levels (#1890).

Additive only: five new tables in the ``hr`` schema. Nothing that exists changes. The
downgrade refuses while any of these tables hold rows.

Revision ID: hrtraininglessons20270115
Revises: carparkschema20270115
"""

import sqlalchemy as sa

from alembic import op

revision = "hrtraininglessons20270115"
down_revision = "carparkschema20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "training_lesson",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("department_id", sa.String(100), nullable=False),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("minutes", sa.Integer(), nullable=True),
        sa.Column("link_url", sa.String(2000), nullable=True),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("ended_at", sa.DateTime(), nullable=True),
        sa.Column("ended_by", sa.Uuid(), nullable=True),
        sa.CheckConstraint(
            "minutes IS NULL OR minutes BETWEEN 1 AND 480",
            name="ck_training_lesson_minutes",
        ),
        sa.CheckConstraint(
            "number BETWEEN 1 AND 999", name="ck_training_lesson_number"
        ),
        sa.ForeignKeyConstraint(
            ["created_by"], ["user.id"], name=op.f("training_lesson_created_by_fkey")
        ),
        sa.ForeignKeyConstraint(
            ["department_id", "organisation_id"],
            ["hr.department.id", "hr.department.organisation_id"],
            name="fk_training_lesson_department_org",
        ),
        sa.ForeignKeyConstraint(
            ["ended_by"], ["user.id"], name=op.f("training_lesson_ended_by_fkey")
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["hr.organisation.id"],
            name=op.f("training_lesson_organisation_id_fkey"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("training_lesson_pkey")),
        schema="hr",
    )
    op.create_index(
        op.f("hr_training_lesson_created_by_idx"),
        "training_lesson",
        ["created_by"],
        schema="hr",
    )
    op.create_index(
        op.f("hr_training_lesson_ended_by_idx"),
        "training_lesson",
        ["ended_by"],
        schema="hr",
    )
    op.create_index(
        op.f("hr_training_lesson_organisation_id_idx"),
        "training_lesson",
        ["organisation_id"],
        schema="hr",
    )
    op.create_index(
        "ix_training_lesson_department_org",
        "training_lesson",
        ["department_id", "organisation_id"],
        schema="hr",
    )
    op.create_index(
        "uq_training_lesson_number",
        "training_lesson",
        ["department_id", "number"],
        unique=True,
        schema="hr",
    )
    op.create_table(
        "training_path",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("department_id", sa.String(100), nullable=False),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("name_key", sa.String(200), nullable=False),
        sa.Column("everyone", sa.Boolean(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("ended_at", sa.DateTime(), nullable=True),
        sa.Column("ended_by", sa.Uuid(), nullable=True),
        sa.ForeignKeyConstraint(
            ["created_by"], ["user.id"], name=op.f("training_path_created_by_fkey")
        ),
        sa.ForeignKeyConstraint(
            ["department_id", "organisation_id"],
            ["hr.department.id", "hr.department.organisation_id"],
            name="fk_training_path_department_org",
        ),
        sa.ForeignKeyConstraint(
            ["ended_by"], ["user.id"], name=op.f("training_path_ended_by_fkey")
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["hr.organisation.id"],
            name=op.f("training_path_organisation_id_fkey"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("training_path_pkey")),
        schema="hr",
    )
    op.create_index(
        op.f("hr_training_path_created_by_idx"),
        "training_path",
        ["created_by"],
        schema="hr",
    )
    op.create_index(
        op.f("hr_training_path_ended_by_idx"),
        "training_path",
        ["ended_by"],
        schema="hr",
    )
    op.create_index(
        op.f("hr_training_path_organisation_id_idx"),
        "training_path",
        ["organisation_id"],
        schema="hr",
    )
    op.create_index(
        "ix_training_path_department_org",
        "training_path",
        ["department_id", "organisation_id"],
        schema="hr",
    )
    op.create_index(
        "uq_training_path_active",
        "training_path",
        ["department_id", "name_key"],
        unique=True,
        schema="hr",
        postgresql_where=sa.text("ended_at IS NULL"),
    )
    op.create_table(
        "training_level_entry",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("lesson_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("level", sa.String(20), nullable=False),
        sa.Column("taught_on", sa.Date(), nullable=False),
        sa.Column("trained_by", sa.Uuid(), nullable=False),
        sa.Column("recorded_by", sa.Uuid(), nullable=False),
        sa.Column("submission_id", sa.Uuid(), nullable=False),
        sa.UniqueConstraint(
            "recorded_by", "submission_id", name="uq_training_level_submission"
        ),
        sa.Column("recorded_at", sa.DateTime(), nullable=False),
        sa.Column("withdrawn_at", sa.DateTime(), nullable=True),
        sa.Column("withdrawn_by", sa.Uuid(), nullable=True),
        sa.Column("withdraw_reason", sa.String(500), nullable=True),
        sa.CheckConstraint(
            "level IN ('seen', 'with_help', 'alone', 'can_teach')",
            name="ck_training_level_entry_level",
        ),
        sa.CheckConstraint(
            "num_nonnulls(withdrawn_at, withdrawn_by, withdraw_reason) IN (0, 3)",
            name="ck_training_level_entry_withdrawn",
        ),
        sa.CheckConstraint(
            "user_id <> recorded_by AND user_id <> trained_by",
            name="ck_training_level_entry_not_own",
        ),
        sa.ForeignKeyConstraint(
            ["lesson_id"],
            ["hr.training_lesson.id"],
            name=op.f("training_level_entry_lesson_id_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["hr.organisation.id"],
            name=op.f("training_level_entry_organisation_id_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["recorded_by"],
            ["user.id"],
            name=op.f("training_level_entry_recorded_by_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["trained_by"],
            ["user.id"],
            name=op.f("training_level_entry_trained_by_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["user.id"], name=op.f("training_level_entry_user_id_fkey")
        ),
        sa.ForeignKeyConstraint(
            ["withdrawn_by"],
            ["user.id"],
            name=op.f("training_level_entry_withdrawn_by_fkey"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("training_level_entry_pkey")),
        schema="hr",
    )
    op.create_index(
        op.f("hr_training_level_entry_organisation_id_idx"),
        "training_level_entry",
        ["organisation_id"],
        schema="hr",
    )
    op.create_index(
        op.f("hr_training_level_entry_recorded_by_idx"),
        "training_level_entry",
        ["recorded_by"],
        schema="hr",
    )
    op.create_index(
        op.f("hr_training_level_entry_trained_by_idx"),
        "training_level_entry",
        ["trained_by"],
        schema="hr",
    )
    op.create_index(
        op.f("hr_training_level_entry_user_id_idx"),
        "training_level_entry",
        ["user_id"],
        schema="hr",
    )
    op.create_index(
        op.f("hr_training_level_entry_withdrawn_by_idx"),
        "training_level_entry",
        ["withdrawn_by"],
        schema="hr",
    )
    op.create_index(
        "ix_training_level_entry_lesson_user",
        "training_level_entry",
        ["lesson_id", "user_id"],
        schema="hr",
    )
    op.create_table(
        "training_path_lesson",
        sa.Column("path_id", sa.Uuid(), nullable=False),
        sa.Column("lesson_id", sa.Uuid(), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["lesson_id"],
            ["hr.training_lesson.id"],
            name=op.f("training_path_lesson_lesson_id_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["path_id"],
            ["hr.training_path.id"],
            name=op.f("training_path_lesson_path_id_fkey"),
        ),
        sa.PrimaryKeyConstraint(
            "path_id", "lesson_id", name=op.f("training_path_lesson_pkey")
        ),
        schema="hr",
    )
    op.create_index(
        op.f("hr_training_path_lesson_lesson_id_idx"),
        "training_path_lesson",
        ["lesson_id"],
        schema="hr",
    )
    op.create_table(
        "training_path_member",
        sa.Column("path_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.ForeignKeyConstraint(
            ["path_id"],
            ["hr.training_path.id"],
            name=op.f("training_path_member_path_id_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["user.id"], name=op.f("training_path_member_user_id_fkey")
        ),
        sa.PrimaryKeyConstraint(
            "path_id", "user_id", name=op.f("training_path_member_pkey")
        ),
        schema="hr",
    )
    op.create_index(
        op.f("hr_training_path_member_user_id_idx"),
        "training_path_member",
        ["user_id"],
        schema="hr",
    )


def downgrade() -> None:
    tables = (
        "training_path_member",
        "training_path_lesson",
        "training_level_entry",
        "training_path",
        "training_lesson",
    )
    bind = op.get_bind()
    bind.execute(
        sa.text(
            "LOCK TABLE "
            + ", ".join(f"hr.{table}" for table in reversed(tables))
            + " IN ACCESS EXCLUSIVE MODE"
        )
    )
    present = []
    for table in tables:
        target = sa.table(table, schema="hr")
        count = bind.execute(
            sa.select(sa.func.count()).select_from(target)
        ).scalar_one()
        if count:
            present.append(f"{table} {count}")
    if present:
        raise RuntimeError("Downgrade refused. Found: " + "; ".join(present))
    for table in tables:
        op.drop_table(table, schema="hr")
