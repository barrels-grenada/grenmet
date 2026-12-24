"""Inspections: templates, plans, inspections, answers and findings (#1881).

Additive: a new ``inspections`` schema. Nothing existing changes.

Revision ID: inspections20270114
Revises: workorders20270114
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "inspections20270114"
down_revision = "workorders20270114"
branch_labels = None
depends_on = None

SCHEMA = "inspections"


def upgrade() -> None:
    op.execute("CREATE SCHEMA IF NOT EXISTS inspections")
    op.create_table(
        "template",
        sa.Column("id", sa.String(40), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.PrimaryKeyConstraint("id", name="template_pkey"),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name="template_organisation_id_fkey",
            ondelete="CASCADE",
        ),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("id", "organisation_id", name="template_id_key"),
        schema="inspections",
    )
    op.create_index(
        "template_organisation_idx",
        "template",
        ["organisation_id", "name"],
        schema="inspections",
    )
    op.create_table(
        "template_version",
        sa.Column("id", sa.String(40), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.PrimaryKeyConstraint("id", name="template_version_pkey"),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name="template_version_organisation_id_fkey",
            ondelete="CASCADE",
        ),
        sa.Column("template_id", sa.String(40), nullable=False),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(10), nullable=False),
        sa.Column("sections", postgresql.JSONB(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("published_by", sa.Uuid(), nullable=True),
        sa.Column("published_at", sa.DateTime(), nullable=True),
        sa.ForeignKeyConstraint(
            ["template_id", "organisation_id"],
            ["inspections.template.id", "inspections.template.organisation_id"],
            name="template_version_template_id_fkey",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "status IN ('draft', 'published', 'retired')",
            name=op.f("template_version_status_check"),
        ),
        sa.UniqueConstraint("id", "organisation_id", name="template_version_id_key"),
        sa.UniqueConstraint(
            "template_id", "number", name="template_version_template_id_key"
        ),
        schema="inspections",
    )
    op.create_index(
        "template_version_organisation_idx",
        "template_version",
        ["organisation_id"],
        schema="inspections",
    )
    op.create_index(
        "template_version_template_idx",
        "template_version",
        ["template_id", "organisation_id"],
        schema="inspections",
    )
    op.create_index(
        "template_version_one_draft_key",
        "template_version",
        ["template_id"],
        unique=True,
        schema="inspections",
        postgresql_where=sa.text("status = 'draft'"),
    )
    op.create_index(
        "template_version_one_published_key",
        "template_version",
        ["template_id"],
        unique=True,
        schema="inspections",
        postgresql_where=sa.text("status = 'published'"),
    )
    op.create_table(
        "plan",
        sa.Column("id", sa.String(40), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.PrimaryKeyConstraint("id", name="plan_pkey"),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name="plan_organisation_id_fkey",
            ondelete="CASCADE",
        ),
        sa.Column("template_id", sa.String(40), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("location", sa.String(200), nullable=True),
        sa.Column("assignee_user_id", sa.Uuid(), nullable=True),
        sa.Column("frequency", sa.String(10), nullable=False),
        sa.Column("times", postgresql.JSONB(), nullable=False),
        sa.Column("weekdays", postgresql.JSONB(), nullable=False),
        sa.Column("month_day", sa.Integer(), nullable=True),
        sa.Column("grace_minutes", sa.Integer(), nullable=False),
        sa.Column("close_minutes", sa.Integer(), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["template_id", "organisation_id"],
            ["inspections.template.id", "inspections.template.organisation_id"],
            name="plan_template_id_fkey",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "frequency IN ('daily', 'weekly', 'monthly')",
            name=op.f("plan_frequency_check"),
        ),
        sa.UniqueConstraint("id", "organisation_id", name="plan_id_key"),
        schema="inspections",
    )
    op.create_index(
        "plan_template_idx",
        "plan",
        ["template_id", "organisation_id"],
        schema="inspections",
    )
    op.create_index(
        "plan_organisation_idx", "plan", ["organisation_id"], schema="inspections"
    )
    op.create_table(
        "plan_period",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.PrimaryKeyConstraint("id", name="plan_period_pkey"),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name="plan_period_organisation_id_fkey",
            ondelete="CASCADE",
        ),
        sa.Column("plan_id", sa.String(40), nullable=False),
        sa.Column("starts_at", sa.DateTime(), nullable=False),
        sa.Column("ends_at", sa.DateTime(), nullable=True),
        sa.Column("schedule", postgresql.JSONB(), nullable=False),
        sa.ForeignKeyConstraint(
            ["plan_id", "organisation_id"],
            ["inspections.plan.id", "inspections.plan.organisation_id"],
            name="plan_period_plan_id_fkey",
            ondelete="CASCADE",
        ),
        schema="inspections",
    )
    op.create_index(
        "plan_period_organisation_idx",
        "plan_period",
        ["organisation_id"],
        schema="inspections",
    )
    op.create_index(
        "plan_period_plan_idx",
        "plan_period",
        ["plan_id", "organisation_id", "starts_at"],
        schema="inspections",
    )
    op.create_table(
        "inspection",
        sa.Column("id", sa.String(40), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.PrimaryKeyConstraint("id", name="inspection_pkey"),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name="inspection_organisation_id_fkey",
            ondelete="CASCADE",
        ),
        sa.Column("client_key", sa.String(100), nullable=False),
        sa.Column("template_id", sa.String(40), nullable=False),
        sa.Column("template_version_id", sa.String(40), nullable=False),
        sa.Column("plan_id", sa.String(40), nullable=True),
        sa.Column("due_at", sa.DateTime(), nullable=True),
        sa.Column("late_after", sa.DateTime(), nullable=True),
        sa.Column("missed_after", sa.DateTime(), nullable=True),
        sa.Column("status", sa.String(12), nullable=False),
        sa.Column("subject_kind", sa.String(12), nullable=True),
        sa.Column("subject_reference", sa.String(80), nullable=True),
        sa.Column("subject_name", sa.String(120), nullable=True),
        sa.Column("location", sa.String(200), nullable=True),
        sa.Column("latitude", sa.Float(), nullable=True),
        sa.Column("longitude", sa.Float(), nullable=True),
        sa.Column("started_by", sa.Uuid(), nullable=False),
        sa.Column("started_at", sa.DateTime(), nullable=False),
        sa.Column("client_started_at", sa.DateTime(), nullable=True),
        sa.Column("finished_by", sa.Uuid(), nullable=True),
        sa.Column("finished_at", sa.DateTime(), nullable=True),
        sa.Column("signature_name", sa.String(120), nullable=True),
        sa.Column("passed", sa.Boolean(), nullable=True),
        sa.Column("not_answered", sa.Integer(), nullable=True),
        sa.Column("not_applicable", sa.Integer(), nullable=True),
        sa.Column("not_checked", sa.Integer(), nullable=True),
        sa.Column("failed_count", sa.Integer(), nullable=True),
        sa.Column("began_at", sa.DateTime(), nullable=False),
        sa.Column("ended_at", sa.DateTime(), nullable=True),
        sa.Column("client_finished_at", sa.DateTime(), nullable=True),
        sa.ForeignKeyConstraint(
            ["template_id", "organisation_id"],
            ["inspections.template.id", "inspections.template.organisation_id"],
            name="inspection_template_id_fkey",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["template_version_id", "organisation_id"],
            [
                "inspections.template_version.id",
                "inspections.template_version.organisation_id",
            ],
            name="inspection_template_version_id_fkey",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["plan_id", "organisation_id"],
            ["inspections.plan.id", "inspections.plan.organisation_id"],
            name="inspection_plan_id_fkey",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "status IN ('in_progress', 'paused', 'finished')",
            name=op.f("inspection_status_check"),
        ),
        sa.CheckConstraint(
            "subject_kind IN ('place', 'asset', 'vehicle', 'contractor', 'person_work')",
            name=op.f("inspection_subject_kind_check"),
        ),
        sa.UniqueConstraint("id", "organisation_id", name="inspection_id_key"),
        sa.UniqueConstraint(
            "organisation_id", "client_key", name="inspection_organisation_id_key"
        ),
        sa.UniqueConstraint("plan_id", "due_at", name="inspection_plan_id_key"),
        schema="inspections",
    )
    op.create_index(
        "inspection_plan_idx",
        "inspection",
        ["plan_id", "organisation_id"],
        schema="inspections",
    )
    op.create_index(
        "inspection_version_idx",
        "inspection",
        ["template_version_id", "organisation_id"],
        schema="inspections",
    )
    op.create_index(
        "inspection_history_idx",
        "inspection",
        ["organisation_id", "started_at"],
        schema="inspections",
    )
    op.create_index(
        "inspection_template_idx",
        "inspection",
        ["template_id", "organisation_id", "started_at"],
        schema="inspections",
    )
    op.create_index(
        "inspection_due_idx",
        "inspection",
        ["organisation_id", "due_at"],
        schema="inspections",
    )
    op.create_index(
        "inspection_subject_idx",
        "inspection",
        ["organisation_id", "subject_reference"],
        schema="inspections",
    )
    op.create_table(
        "answer",
        sa.Column("id", sa.String(40), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.PrimaryKeyConstraint("id", name="answer_pkey"),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name="answer_organisation_id_fkey",
            ondelete="CASCADE",
        ),
        sa.Column("inspection_id", sa.String(40), nullable=False),
        sa.Column("criterion_key", sa.String(40), nullable=False),
        sa.Column("client_key", sa.String(100), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("result", sa.String(16), nullable=False),
        sa.Column("number", sa.Float(), nullable=True),
        sa.Column("text", sa.Text(), nullable=True),
        sa.Column("choice", sa.String(80), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("photo_ids", postgresql.JSONB(), nullable=False),
        sa.Column("severity", sa.String(10), nullable=True),
        sa.Column("severity_reason", sa.Text(), nullable=True),
        sa.Column("immediate_action", sa.Text(), nullable=True),
        sa.Column("location", sa.String(200), nullable=True),
        sa.Column("latitude", sa.Float(), nullable=True),
        sa.Column("longitude", sa.Float(), nullable=True),
        sa.Column("raise_now", sa.Boolean(), nullable=False),
        sa.Column("known_finding_id", sa.String(40), nullable=True),
        sa.Column("answered_by", sa.Uuid(), nullable=False),
        sa.Column("client_time", sa.DateTime(), nullable=False),
        sa.Column("received_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["inspection_id", "organisation_id"],
            ["inspections.inspection.id", "inspections.inspection.organisation_id"],
            name="answer_inspection_id_fkey",
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint(
            "organisation_id", "client_key", name="answer_organisation_id_key"
        ),
        schema="inspections",
    )
    op.create_index(
        "answer_current_idx",
        "answer",
        ["inspection_id", "organisation_id", "criterion_key", "client_time"],
        schema="inspections",
    )
    op.create_table(
        "correction",
        sa.Column("id", sa.String(40), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.PrimaryKeyConstraint("id", name="correction_pkey"),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name="correction_organisation_id_fkey",
            ondelete="CASCADE",
        ),
        sa.Column("inspection_id", sa.String(40), nullable=False),
        sa.Column("criterion_key", sa.String(40), nullable=True),
        sa.Column("client_key", sa.String(100), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.UniqueConstraint(
            "organisation_id", "client_key", name="correction_organisation_id_key"
        ),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["inspection_id", "organisation_id"],
            ["inspections.inspection.id", "inspections.inspection.organisation_id"],
            name="correction_inspection_id_fkey",
            ondelete="CASCADE",
        ),
        schema="inspections",
    )
    op.create_index(
        "correction_organisation_idx",
        "correction",
        ["organisation_id"],
        schema="inspections",
    )
    op.create_index(
        "correction_inspection_idx",
        "correction",
        ["inspection_id", "organisation_id", "created_at"],
        schema="inspections",
    )
    op.create_table(
        "finding",
        sa.Column("id", sa.String(40), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.PrimaryKeyConstraint("id", name="finding_pkey"),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name="finding_organisation_id_fkey",
            ondelete="CASCADE",
        ),
        sa.Column("inspection_id", sa.String(40), nullable=True),
        sa.Column("criterion_key", sa.String(40), nullable=True),
        sa.Column("client_key", sa.String(100), nullable=True),
        sa.Column("request_hash", sa.String(64), nullable=True),
        sa.Column("severity_lowered_from", sa.String(10), nullable=True),
        sa.Column("severity_lowered_by", sa.Uuid(), nullable=True),
        sa.Column("severity_lowered_at", sa.DateTime(), nullable=True),
        sa.Column("severity_lower_reason", sa.Text(), nullable=True),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("severity", sa.String(10), nullable=False),
        sa.Column("location", sa.String(200), nullable=True),
        sa.Column("latitude", sa.Float(), nullable=True),
        sa.Column("longitude", sa.Float(), nullable=True),
        sa.Column("immediate_action", sa.Text(), nullable=True),
        sa.Column("photo_ids", postgresql.JSONB(), nullable=False),
        sa.Column("status", sa.String(14), nullable=False),
        sa.Column("raised_by", sa.Uuid(), nullable=False),
        sa.Column("raised_at", sa.DateTime(), nullable=False),
        sa.Column("work_order_id", sa.String(100), nullable=True),
        sa.Column("work_order_number", sa.String(40), nullable=True),
        sa.Column("work_order_status", sa.String(20), nullable=True),
        sa.Column("work_order_reason", sa.Text(), nullable=True),
        sa.Column("work_order_version", sa.Integer(), nullable=True),
        sa.Column("work_order_request_id", sa.String(40), nullable=True),
        sa.Column("work_order_requests", sa.Integer(), nullable=False),
        sa.Column("work_order_unheard_id", sa.String(40), nullable=True),
        sa.Column("work_order_repaired_by", sa.Uuid(), nullable=True),
        sa.Column("solve_before", sa.Date(), nullable=True),
        sa.Column("safety_case_id", sa.String(100), nullable=True),
        sa.Column("safety_case_reference", sa.String(40), nullable=True),
        sa.Column("closed_by", sa.Uuid(), nullable=True),
        sa.Column("closed_at", sa.DateTime(), nullable=True),
        sa.Column("closing_note", sa.Text(), nullable=True),
        sa.ForeignKeyConstraint(
            ["inspection_id", "organisation_id"],
            ["inspections.inspection.id", "inspections.inspection.organisation_id"],
            name="finding_inspection_id_fkey",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "status IN ('open', 'work_ordered', 'solved', 'accepted')",
            name=op.f("finding_status_check"),
        ),
        sa.CheckConstraint(
            "severity IN ('low', 'medium', 'high', 'critical')",
            name=op.f("finding_severity_check"),
        ),
        sa.CheckConstraint(
            "work_order_status ~ '^[a-z_]+$'",
            name=op.f("finding_work_order_status_check"),
        ),
        sa.UniqueConstraint("id", "organisation_id", name="finding_id_key"),
        sa.UniqueConstraint(
            "organisation_id", "client_key", name="finding_organisation_id_key"
        ),
        schema="inspections",
    )
    op.create_index(
        "finding_point_key",
        "finding",
        ["inspection_id", "criterion_key"],
        unique=True,
        schema="inspections",
        postgresql_where=sa.text("status IN ('open', 'work_ordered')"),
    )
    op.create_index(
        "finding_inspection_idx",
        "finding",
        ["inspection_id", "organisation_id"],
        schema="inspections",
    )
    op.create_index(
        "finding_open_idx",
        "finding",
        ["organisation_id", "status", "raised_at"],
        schema="inspections",
    )
    op.create_table(
        "photo",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.PrimaryKeyConstraint("id", name="photo_pkey"),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name="photo_organisation_id_fkey",
            ondelete="CASCADE",
        ),
        sa.Column("file_id", sa.Uuid(), nullable=False),
        sa.UniqueConstraint(
            "organisation_id", "file_id", name="photo_organisation_id_key"
        ),
        schema="inspections",
    )
    op.create_index(
        "photo_file_idx",
        "photo",
        ["file_id"],
        schema="inspections",
    )


def downgrade() -> None:
    op.drop_table("photo", schema="inspections")
    op.drop_table("finding", schema="inspections")
    op.drop_table("correction", schema="inspections")
    op.drop_table("answer", schema="inspections")
    op.drop_table("inspection", schema="inspections")
    op.drop_table("plan_period", schema="inspections")
    op.drop_table("plan", schema="inspections")
    op.drop_table("template_version", schema="inspections")
    op.drop_table("template", schema="inspections")
    op.execute("DROP SCHEMA IF EXISTS inspections")
