"""Organisation work orders, assets and preventive maintenance (#1880)."""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "workorders20270114"
down_revision = "rostersharedkeys20270113"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE SCHEMA IF NOT EXISTS workorders")
    op.create_table(
        "asset",
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("code", sa.String(length=24), nullable=False),
        sa.Column("kind", sa.String(length=100), nullable=False),
        sa.Column("place", sa.String(length=200), nullable=False),
        sa.Column("in_service", sa.Boolean(), nullable=False),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("id", sa.String(length=100), nullable=False),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("asset_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("asset_pkey")),
        sa.UniqueConstraint(
            "organisation_id", "code", name=op.f("asset_organisation_id_key")
        ),
        schema="workorders",
    )
    op.create_table(
        "counter",
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("year", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("last_number", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("counter_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("organisation_id", "year", name=op.f("counter_pkey")),
        schema="workorders",
    )
    op.create_table(
        "template",
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("priority", sa.String(length=10), nullable=False),
        sa.Column("category", sa.String(length=100), nullable=False),
        sa.Column("checks", postgresql.JSONB(), nullable=False),
        sa.Column("id", sa.String(length=100), nullable=False),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("template_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("template_pkey")),
        schema="workorders",
    )
    op.create_table(
        "schedule",
        sa.Column("template_id", sa.String(length=100), nullable=False),
        sa.Column("asset_id", sa.String(length=100), nullable=True),
        sa.Column("place", sa.String(length=200), nullable=False),
        sa.Column("every", sa.Integer(), nullable=False),
        sa.Column("unit", sa.String(length=10), nullable=False),
        sa.Column("first_due", sa.Date(), nullable=False),
        sa.Column("next_due", sa.Date(), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False),
        sa.Column("id", sa.String(length=100), nullable=False),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint(
            "every > 0 AND unit IN ('days','weeks','months')",
            name=op.f("schedule_period_check"),
        ),
        sa.ForeignKeyConstraint(
            ["asset_id"], ["workorders.asset.id"], name=op.f("schedule_asset_id_fkey")
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("schedule_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["template_id"],
            ["workorders.template.id"],
            name=op.f("schedule_template_id_fkey"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("schedule_pkey")),
        schema="workorders",
    )
    op.create_table(
        "work_order",
        sa.Column("number", sa.String(length=30), nullable=False),
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("place", sa.String(length=200), nullable=False),
        sa.Column("place_kind", sa.String(length=60), nullable=True),
        sa.Column("place_id", sa.String(length=100), nullable=True),
        sa.Column("priority", sa.String(length=10), nullable=False),
        sa.Column("category", sa.String(length=100), nullable=False),
        sa.Column("asset_id", sa.String(length=100), nullable=True),
        sa.Column("template_id", sa.String(length=100), nullable=True),
        sa.Column("requested_by", sa.Uuid(), nullable=True),
        sa.Column("assigned_to", sa.Uuid(), nullable=True),
        sa.Column("team", sa.String(length=100), nullable=True),
        sa.Column("due_at", sa.DateTime(), nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("waiting_reason", sa.String(length=500), nullable=True),
        sa.Column("waiting_until", sa.Date(), nullable=True),
        sa.Column("waiting_since", sa.DateTime(), nullable=True),
        sa.Column("started_at", sa.DateTime(), nullable=True),
        sa.Column("latitude", sa.Float(), nullable=True),
        sa.Column("longitude", sa.Float(), nullable=True),
        sa.Column("completed_by", sa.Uuid(), nullable=True),
        sa.Column("completed_at", sa.DateTime(), nullable=True),
        sa.Column("closed_by", sa.Uuid(), nullable=True),
        sa.Column("closed_at", sa.DateTime(), nullable=True),
        sa.Column("cancel_reason", sa.String(length=500), nullable=True),
        sa.Column("source_kind", sa.String(length=60), nullable=True),
        sa.Column("source_id", sa.String(length=100), nullable=True),
        sa.Column("request_id", sa.String(length=100), nullable=True),
        sa.Column("schedule_id", sa.String(length=100), nullable=True),
        sa.Column("scheduled_for", sa.Date(), nullable=True),
        sa.Column("id", sa.String(length=100), nullable=False),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint(
            "priority IN ('urgent','high','normal','low')",
            name=op.f("work_order_priority_check"),
        ),
        sa.CheckConstraint(
            "status IN ('open','assigned','in_progress','waiting','done','closed','cancelled')",
            name=op.f("work_order_status_check"),
        ),
        sa.CheckConstraint(
            "(source_kind IS NULL) = (source_id IS NULL)",
            name=op.f("work_order_source_pair_check"),
        ),
        sa.CheckConstraint(
            "assigned_to IS NULL OR team IS NULL",
            name=op.f("work_order_one_assignee_check"),
        ),
        sa.ForeignKeyConstraint(
            ["asset_id"], ["workorders.asset.id"], name=op.f("work_order_asset_id_fkey")
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("work_order_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["schedule_id"],
            ["workorders.schedule.id"],
            name=op.f("work_order_schedule_id_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["template_id"],
            ["workorders.template.id"],
            name=op.f("work_order_template_id_fkey"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("work_order_pkey")),
        sa.UniqueConstraint("organisation_id", "number", name="wo_number_key"),
        sa.UniqueConstraint("schedule_id", "scheduled_for", name="wo_occurrence_key"),
        schema="workorders",
    )
    op.create_table(
        "order_check",
        sa.Column("order_id", sa.String(length=100), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("label", sa.String(length=200), nullable=False),
        sa.Column("required", sa.Boolean(), nullable=False),
        sa.Column("done_by", sa.Uuid(), nullable=True),
        sa.Column("done_at", sa.DateTime(), nullable=True),
        sa.Column("done_recorded_at", sa.DateTime(), nullable=True),
        sa.Column("id", sa.String(length=100), nullable=False),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["order_id"],
            ["workorders.work_order.id"],
            name=op.f("order_check_order_id_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("order_check_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("order_check_pkey")),
        sa.UniqueConstraint(
            "order_id", "position", name=op.f("order_check_order_id_key")
        ),
        schema="workorders",
    )
    op.create_table(
        "line",
        sa.Column("order_id", sa.String(length=100), nullable=False),
        sa.Column("author_id", sa.Uuid(), nullable=True),
        sa.Column("text", sa.Text(), nullable=True),
        sa.Column("minutes", sa.Integer(), nullable=True),
        sa.Column("part", sa.String(length=200), nullable=True),
        sa.Column("quantity", sa.Integer(), nullable=True),
        sa.Column("file_id", sa.Uuid(), nullable=True),
        sa.Column("source_file_id", sa.Uuid(), nullable=True),
        sa.Column("photo_missing", sa.Boolean(), nullable=False),
        sa.Column("returned", sa.Boolean(), nullable=False),
        sa.Column("hidden_by", sa.Uuid(), nullable=True),
        sa.Column("hidden_at", sa.DateTime(), nullable=True),
        sa.Column("hidden_reason", sa.String(length=500), nullable=True),
        sa.Column("hidden_file_id", sa.Uuid(), nullable=True),
        sa.Column("id", sa.String(length=100), nullable=False),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["order_id"], ["workorders.work_order.id"], name=op.f("line_order_id_fkey")
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("line_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("line_pkey")),
        sa.UniqueConstraint("order_id", "file_id", name=op.f("line_order_id_key")),
        schema="workorders",
    )
    op.create_index(
        "wo_template_org_idx",
        "template",
        ["organisation_id"],
        unique=False,
        schema="workorders",
    )
    op.create_index(
        "wo_schedule_due_idx",
        "schedule",
        ["next_due", "organisation_id"],
        unique=False,
        schema="workorders",
    )
    op.create_index(
        "wo_asset_idx",
        "work_order",
        ["asset_id"],
        unique=False,
        schema="workorders",
    )
    op.create_index(
        "wo_board_idx",
        "work_order",
        ["organisation_id", "status", "due_at"],
        unique=False,
        schema="workorders",
    )
    op.create_index(
        "wo_schedule_org_idx",
        "schedule",
        ["organisation_id"],
        unique=False,
        schema="workorders",
    )
    op.create_index(
        "wo_schedule_asset_idx",
        "schedule",
        ["asset_id"],
        unique=False,
        schema="workorders",
    )
    op.create_index(
        "wo_schedule_template_idx",
        "schedule",
        ["template_id"],
        unique=False,
        schema="workorders",
    )
    op.create_index(
        "wo_template_idx",
        "work_order",
        ["template_id"],
        unique=False,
        schema="workorders",
    )
    op.create_index(
        "wo_check_org_idx",
        "order_check",
        ["organisation_id"],
        unique=False,
        schema="workorders",
    )
    op.create_index(
        "wo_line_org_idx",
        "line",
        ["organisation_id"],
        unique=False,
        schema="workorders",
    )
    op.create_index(
        "wo_line_file_idx",
        "line",
        ["file_id"],
        unique=False,
        schema="workorders",
    )
    op.create_index(
        "wo_source_idx",
        "work_order",
        ["organisation_id", "source_kind", "source_id"],
        unique=False,
        schema="workorders",
    )
    op.create_index(
        "wo_unfinished_source_key",
        "work_order",
        ["organisation_id", "source_kind", "source_id"],
        unique=True,
        schema="workorders",
        postgresql_where=sa.text("status NOT IN ('closed','cancelled')"),
    )
    op.create_table(
        "source_request",
        sa.Column("source_kind", sa.String(length=60), nullable=False),
        sa.Column("source_id", sa.String(length=100), nullable=False),
        sa.Column("request_id", sa.String(length=100), nullable=False),
        sa.Column("request_number", sa.Integer(), nullable=True),
        sa.Column("order_id", sa.String(length=100), nullable=True),
        sa.Column("id", sa.String(length=100), nullable=False),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["order_id"],
            ["workorders.work_order.id"],
            name=op.f("source_request_order_id_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("source_request_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("source_request_pkey")),
        sa.UniqueConstraint(
            "organisation_id",
            "source_kind",
            "source_id",
            "request_id",
            name="wo_request_key",
        ),
        schema="workorders",
    )
    op.create_index(
        "wo_request_order_idx",
        "source_request",
        ["order_id"],
        unique=False,
        schema="workorders",
    )
    op.create_table(
        "order_event",
        sa.Column("order_id", sa.String(length=100), nullable=False),
        sa.Column("what", sa.String(length=20), nullable=False),
        sa.Column("by", sa.Uuid(), nullable=True),
        sa.Column("at", sa.DateTime(), nullable=False),
        sa.Column("occurred_at", sa.DateTime(), nullable=True),
        sa.Column("reason", sa.String(length=500), nullable=True),
        sa.Column("line_id", sa.String(length=100), nullable=True),
        sa.Column("id", sa.String(length=100), nullable=False),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["line_id"],
            ["workorders.line.id"],
            name=op.f("order_event_line_id_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["order_id"],
            ["workorders.work_order.id"],
            name=op.f("order_event_order_id_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("order_event_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("order_event_pkey")),
        schema="workorders",
    )
    op.create_index(
        "wo_line_hidden_file_idx",
        "line",
        ["hidden_file_id"],
        unique=False,
        schema="workorders",
    )
    op.create_index(
        "wo_line_source_file_idx",
        "line",
        ["source_file_id"],
        unique=False,
        schema="workorders",
    )
    op.create_index(
        "wo_event_order_idx",
        "order_event",
        ["order_id", "created_at"],
        unique=False,
        schema="workorders",
    )
    op.create_index(
        "wo_event_org_idx",
        "order_event",
        ["organisation_id"],
        unique=False,
        schema="workorders",
    )
    op.create_index(
        "wo_event_line_idx",
        "order_event",
        ["line_id"],
        unique=False,
        schema="workorders",
    )


def downgrade() -> None:
    op.drop_index("wo_line_file_idx", table_name="line", schema="workorders")
    op.drop_index("wo_line_org_idx", table_name="line", schema="workorders")
    op.drop_index("wo_check_org_idx", table_name="order_check", schema="workorders")
    op.drop_index("wo_template_idx", table_name="work_order", schema="workorders")
    op.drop_index(
        "wo_schedule_template_idx", table_name="schedule", schema="workorders"
    )
    op.drop_index("wo_schedule_asset_idx", table_name="schedule", schema="workorders")
    op.drop_index("wo_schedule_org_idx", table_name="schedule", schema="workorders")
    op.drop_index("wo_board_idx", table_name="work_order", schema="workorders")
    op.drop_index("wo_asset_idx", table_name="work_order", schema="workorders")
    op.drop_index("wo_schedule_due_idx", table_name="schedule", schema="workorders")
    op.drop_index("wo_template_org_idx", table_name="template", schema="workorders")
    op.drop_table("order_event", schema="workorders")
    op.drop_table("source_request", schema="workorders")
    op.drop_table("line", schema="workorders")
    op.drop_table("order_check", schema="workorders")
    op.drop_table("work_order", schema="workorders")
    op.drop_table("schedule", schema="workorders")
    op.drop_table("template", schema="workorders")
    op.drop_table("counter", schema="workorders")
    op.drop_table("asset", schema="workorders")
    op.execute("DROP SCHEMA workorders")
