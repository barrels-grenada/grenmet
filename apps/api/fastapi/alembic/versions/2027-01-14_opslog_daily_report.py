"""Operations log: actions, daily report and projects (#1873).

Additive only: nullable columns on ``opslog.entry`` (who does an open item and by
when), ``opslog.log.airport`` and ``incidents.incident.airport``, and six new
tables in ``opslog``. Nothing existing changes.

Revision ID: opslogdailyreport20270114
Revises: inspections20270114
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "opslogdailyreport20270114"
down_revision = "inspections20270114"
branch_labels = None
depends_on = None

SCHEMA = "opslog"

ACTION_COLUMNS = (
    ("follow_up_owner_id", sa.Uuid()),
    ("follow_up_team", sa.String(80)),
    ("follow_up_due_on", sa.Date()),
    ("follow_up_started_at", sa.DateTime()),
    ("follow_up_dropped_reason", sa.String(500)),
)


def upgrade() -> None:
    for name, column_type in ACTION_COLUMNS:
        op.add_column(
            "entry", sa.Column(name, column_type, nullable=True), schema=SCHEMA
        )
    op.add_column(
        "log", sa.Column("airport", sa.String(4), nullable=True), schema=SCHEMA
    )
    op.add_column(
        "incident",
        sa.Column("airport", sa.String(4), nullable=True),
        schema="incidents",
    )

    op.create_table(
        "follow_up_period",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("entry_id", sa.String(100), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("opened_at", sa.DateTime(), nullable=False),
        sa.Column("started_at", sa.DateTime(), nullable=True),
        sa.Column("closed_at", sa.DateTime(), nullable=False),
        sa.Column("dropped_reason", sa.String(500), nullable=True),
        sa.ForeignKeyConstraint(
            ["entry_id"],
            [f"{SCHEMA}.entry.id"],
            name=op.f("follow_up_period_entry_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("follow_up_period_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "closed_at >= opened_at", name=op.f("follow_up_period_order_check")
        ),
        schema=SCHEMA,
    )
    op.create_index(
        op.f("opslog_follow_up_period_entry_id_idx"),
        "follow_up_period",
        ["entry_id"],
        schema=SCHEMA,
    )
    op.create_index(
        op.f("opslog_follow_up_period_organisation_id_idx"),
        "follow_up_period",
        ["organisation_id"],
        schema=SCHEMA,
    )

    op.create_table(
        "daily_report",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("airport", sa.String(4), nullable=True),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("staffing", sa.Text(), nullable=True),
        sa.Column("equipment", sa.Text(), nullable=True),
        sa.Column("works", sa.Text(), nullable=True),
        sa.Column("remark", sa.Text(), nullable=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_by", sa.Uuid(), nullable=True),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("daily_report_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        # One report for each airport and day; no airport is one "airport" too.
        sa.UniqueConstraint(
            "organisation_id",
            "airport",
            "day",
            name="daily_report_organisation_airport_day",
            postgresql_nulls_not_distinct=True,
        ),
        schema=SCHEMA,
    )

    op.create_table(
        "daily_report_version",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("report_id", sa.String(100), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("reason", sa.String(500), nullable=True),
        sa.Column("content", postgresql.JSONB(), nullable=False),
        sa.Column("submitted_by", sa.Uuid(), nullable=False),
        sa.Column("submitted_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["report_id"],
            [f"{SCHEMA}.daily_report.id"],
            name=op.f("daily_report_version_report_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("daily_report_version_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("report_id", "number", name="daily_report_version_number"),
        sa.CheckConstraint(
            "number = 1 OR reason IS NOT NULL",
            name=op.f("daily_report_version_reason_check"),
        ),
        schema=SCHEMA,
    )
    op.create_index(
        op.f("opslog_daily_report_version_organisation_id_idx"),
        "daily_report_version",
        ["organisation_id"],
        schema=SCHEMA,
    )

    op.create_table(
        "project",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("airport", sa.String(4), nullable=True),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("archived_at", sa.DateTime(), nullable=True),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("project_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "char_length(name) BETWEEN 1 AND 120", name=op.f("project_name_check")
        ),
        schema=SCHEMA,
    )
    op.create_index(
        op.f("opslog_project_organisation_id_idx"),
        "project",
        ["organisation_id"],
        schema=SCHEMA,
    )

    op.create_table(
        "project_archived_period",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("project_id", sa.String(100), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("archived_at", sa.DateTime(), nullable=False),
        sa.Column("restored_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["project_id"],
            [f"{SCHEMA}.project.id"],
            name=op.f("project_archived_period_project_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("project_archived_period_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "restored_at >= archived_at",
            name=op.f("project_archived_period_order_check"),
        ),
        schema=SCHEMA,
    )
    op.create_index(
        op.f("opslog_project_archived_period_project_id_idx"),
        "project_archived_period",
        ["project_id"],
        schema=SCHEMA,
    )
    op.create_index(
        op.f("opslog_project_archived_period_organisation_id_idx"),
        "project_archived_period",
        ["organisation_id"],
        schema=SCHEMA,
    )

    op.create_table(
        "project_note",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("project_id", sa.String(100), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("week_of", sa.Date(), nullable=False),
        sa.Column("state", sa.String(10), nullable=False),
        sa.Column("percent", sa.SmallInteger(), nullable=False),
        sa.Column("next_step", sa.String(500), nullable=False),
        sa.Column("risk", sa.String(500), nullable=True),
        sa.Column("author_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["project_id"],
            [f"{SCHEMA}.project.id"],
            name=op.f("project_note_project_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("project_note_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "state IN ('on_track', 'at_risk', 'delayed', 'finished')",
            name=op.f("project_note_state_check"),
        ),
        sa.CheckConstraint(
            "percent BETWEEN 0 AND 100", name=op.f("project_note_percent_check")
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "project_note_project_week_idx",
        "project_note",
        ["project_id", "week_of"],
        schema=SCHEMA,
    )
    op.create_index(
        op.f("opslog_project_note_organisation_id_idx"),
        "project_note",
        ["organisation_id"],
        schema=SCHEMA,
    )


def downgrade() -> None:
    for table in (
        "project_note",
        "project_archived_period",
        "project",
        "daily_report_version",
        "daily_report",
        "follow_up_period",
    ):
        op.drop_table(table, schema=SCHEMA)
    op.drop_column("incident", "airport", schema="incidents")
    op.drop_column("log", "airport", schema=SCHEMA)
    for name, _ in reversed(ACTION_COLUMNS):
        op.drop_column("entry", name, schema=SCHEMA)
