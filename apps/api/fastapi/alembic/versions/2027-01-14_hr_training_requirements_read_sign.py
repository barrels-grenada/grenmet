"""Required training per department and position, and read and sign (#1890).

Additive only: ``hr.training_requirement`` and the four ``hr.read_sign_*`` tables are
new. ``hr.employee_document.user_id`` becomes nullable, so the one document store can
hold a file of the organisation; every existing row keeps its person.

The downgrade removes the rows of organisation files (their objects stay in storage),
because the column cannot be made mandatory again while they exist.

Revision ID: hrtrainingreadsign20270114
Revises: rostersharedkeys20270113
"""

import sqlalchemy as sa

from alembic import op

revision = "hrtrainingreadsign20270114"
down_revision = "rostersharedkeys20270113"
branch_labels = None
depends_on = None

SCHEMA = "hr"


def upgrade() -> None:
    op.alter_column(
        "employee_document",
        "user_id",
        existing_type=sa.Uuid(),
        nullable=True,
        schema=SCHEMA,
    )

    op.create_table(
        "training_requirement",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("department_id", sa.String(100), nullable=False),
        sa.Column("position", sa.String(150), nullable=True),
        sa.Column("position_key", sa.String(300), nullable=False),
        sa.Column("course_name", sa.String(200), nullable=False),
        sa.Column("course_key", sa.String(400), nullable=False),
        sa.Column("valid_months", sa.Integer(), nullable=True),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("ended_at", sa.DateTime(), nullable=True),
        sa.Column("ended_by", sa.Uuid(), nullable=True),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["hr.organisation.id"],
            name=op.f("training_requirement_organisation_id_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["department_id", "organisation_id"],
            ["hr.department.id", "hr.department.organisation_id"],
            name="fk_training_requirement_department_org",
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["user.id"],
            name=op.f("training_requirement_created_by_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["ended_by"], ["user.id"], name=op.f("training_requirement_ended_by_fkey")
        ),
        sa.CheckConstraint(
            "valid_months IS NULL OR valid_months BETWEEN 1 AND 120",
            name="ck_training_requirement_valid_months",
        ),
        schema=SCHEMA,
    )
    for column in ("organisation_id", "created_by", "ended_by"):
        op.create_index(
            op.f(f"hr_training_requirement_{column}_idx"),
            "training_requirement",
            [column],
            schema=SCHEMA,
        )
    op.create_index(
        "ix_training_requirement_department_org",
        "training_requirement",
        ["department_id", "organisation_id"],
        schema=SCHEMA,
    )
    op.create_index(
        "uq_training_requirement_active",
        "training_requirement",
        ["department_id", "position_key", "course_key"],
        unique=True,
        schema=SCHEMA,
        postgresql_where=sa.text("ended_at IS NULL"),
    )

    op.create_table(
        "read_sign_document",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("title", sa.String(255), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("withdrawn_at", sa.DateTime(), nullable=True),
        sa.Column("withdrawn_by", sa.Uuid(), nullable=True),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["hr.organisation.id"],
            name=op.f("read_sign_document_organisation_id_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["created_by"], ["user.id"], name=op.f("read_sign_document_created_by_fkey")
        ),
        sa.ForeignKeyConstraint(
            ["withdrawn_by"],
            ["user.id"],
            name=op.f("read_sign_document_withdrawn_by_fkey"),
        ),
        schema=SCHEMA,
    )
    for column in ("organisation_id", "created_by", "withdrawn_by"):
        op.create_index(
            op.f(f"hr_read_sign_document_{column}_idx"),
            "read_sign_document",
            [column],
            schema=SCHEMA,
        )

    op.create_table(
        "read_sign_version",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("document_id", sa.Uuid(), nullable=False),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("employee_document_id", sa.Uuid(), nullable=False),
        sa.Column("file_sha256", sa.String(64), nullable=False),
        sa.Column("change_note", sa.String(1000), nullable=True),
        sa.Column("due_on", sa.Date(), nullable=False),
        sa.Column("everyone", sa.Boolean(), nullable=False),
        sa.Column("published_by", sa.Uuid(), nullable=False),
        sa.Column("published_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["document_id"],
            ["hr.read_sign_document.id"],
            name=op.f("read_sign_version_document_id_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["employee_document_id"],
            ["hr.employee_document.id"],
            name=op.f("read_sign_version_employee_document_id_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["published_by"],
            ["user.id"],
            name=op.f("read_sign_version_published_by_fkey"),
        ),
        sa.UniqueConstraint(
            "document_id", "number", name="uq_read_sign_version_document_number"
        ),
        sa.UniqueConstraint(
            "employee_document_id",
            name=op.f("read_sign_version_employee_document_id_key"),
        ),
        schema=SCHEMA,
    )
    op.create_index(
        op.f("hr_read_sign_version_published_by_idx"),
        "read_sign_version",
        ["published_by"],
        schema=SCHEMA,
    )

    op.create_table(
        "read_sign_audience",
        sa.Column("version_id", sa.Uuid(), primary_key=True),
        sa.Column("department_id", sa.String(100), primary_key=True),
        sa.ForeignKeyConstraint(
            ["version_id"],
            ["hr.read_sign_version.id"],
            name=op.f("read_sign_audience_version_id_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["department_id"],
            ["hr.department.id"],
            name=op.f("read_sign_audience_department_id_fkey"),
        ),
        schema=SCHEMA,
    )
    op.create_index(
        op.f("hr_read_sign_audience_department_id_idx"),
        "read_sign_audience",
        ["department_id"],
        schema=SCHEMA,
    )

    op.create_table(
        "read_sign_receipt",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("version_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("opened_at", sa.DateTime(), nullable=False),
        sa.Column("confirmed_at", sa.DateTime(), nullable=True),
        sa.Column("signer_name", sa.String(255), nullable=True),
        sa.Column("department_id", sa.String(100), nullable=True),
        sa.ForeignKeyConstraint(
            ["version_id"],
            ["hr.read_sign_version.id"],
            name=op.f("read_sign_receipt_version_id_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["user.id"], name=op.f("read_sign_receipt_user_id_fkey")
        ),
        sa.ForeignKeyConstraint(
            ["department_id"],
            ["hr.department.id"],
            name=op.f("read_sign_receipt_department_id_fkey"),
        ),
        sa.UniqueConstraint(
            "version_id", "user_id", name="uq_read_sign_receipt_version_user"
        ),
        sa.CheckConstraint(
            "num_nonnulls(confirmed_at, signer_name, department_id) IN (0, 3)",
            name="ck_read_sign_receipt_signed_by_name",
        ),
        schema=SCHEMA,
    )
    for column in ("user_id", "department_id"):
        op.create_index(
            op.f(f"hr_read_sign_receipt_{column}_idx"),
            "read_sign_receipt",
            [column],
            schema=SCHEMA,
        )


def downgrade() -> None:
    for table in (
        "read_sign_receipt",
        "read_sign_audience",
        "read_sign_version",
        "read_sign_document",
        "training_requirement",
    ):
        op.drop_table(table, schema=SCHEMA)
    op.execute(sa.text("DELETE FROM hr.employee_document WHERE user_id IS NULL"))
    op.alter_column(
        "employee_document",
        "user_id",
        existing_type=sa.Uuid(),
        nullable=False,
        schema=SCHEMA,
    )
