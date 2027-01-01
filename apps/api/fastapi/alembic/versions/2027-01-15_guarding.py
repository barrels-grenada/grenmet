"""Security shifts: posts, patrols, shifts, duties, rounds and reports

Revision ID: guarding20270115
Revises: budgetdeputystate20270115
Create Date: 2027-01-15

Additive: a new schema with new, empty tables.
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "guarding20270115"
down_revision = "budgetdeputystate20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE SCHEMA IF NOT EXISTS guarding")
    op.create_table(
        "workplace",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("airport", sa.String(length=4), nullable=False),
        sa.Column("chosen_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("workplace_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("workplace_pkey")),
        sa.UniqueConstraint(
            "organisation_id", "user_id", "airport", name="workplace_once"
        ),
        schema="guarding",
    )
    op.create_table(
        "patrol",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("airport", sa.String(length=4), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("points", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("per_shift", sa.Integer(), nullable=True),
        sa.Column("archived_at", sa.DateTime(), nullable=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint(
            "per_shift IS NULL OR per_shift BETWEEN 1 AND 50",
            name=op.f("patrol_per_shift_check"),
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("patrol_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("patrol_pkey")),
        sa.UniqueConstraint("organisation_id", "airport", "name", name="patrol_name"),
        schema="guarding",
    )
    op.create_index(
        op.f("guarding_patrol_organisation_id_idx"),
        "patrol",
        ["organisation_id"],
        unique=False,
        schema="guarding",
    )
    op.create_table(
        "post",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("airport", sa.String(length=4), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("archived_at", sa.DateTime(), nullable=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("post_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("post_pkey")),
        sa.UniqueConstraint("organisation_id", "airport", "name", name="post_name"),
        schema="guarding",
    )
    op.create_index(
        op.f("guarding_post_organisation_id_idx"),
        "post",
        ["organisation_id"],
        unique=False,
        schema="guarding",
    )
    op.create_table(
        "report_counter",
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("year", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("last_number", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("report_counter_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "organisation_id", "year", name=op.f("report_counter_pkey")
        ),
        schema="guarding",
    )
    op.create_table(
        "shift",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("airport", sa.String(length=4), nullable=False),
        sa.Column("started_by", sa.Uuid(), nullable=False),
        sa.Column("started_at", sa.DateTime(), nullable=False),
        sa.Column("handed_over_by", sa.Uuid(), nullable=True),
        sa.Column("handed_over_at", sa.DateTime(), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column(
            "summary",
            postgresql.JSONB(none_as_null=True, astext_type=sa.Text()),
            nullable=True,
        ),
        sa.Column("accepted_by", sa.Uuid(), nullable=True),
        sa.Column("accepted_at", sa.DateTime(), nullable=True),
        sa.Column("accepted_alone", sa.String(length=500), nullable=True),
        sa.CheckConstraint(
            "(handed_over_at IS NULL) = (summary IS NULL)",
            name=op.f("shift_handover_check"),
        ),
        sa.CheckConstraint(
            "accepted_at IS NULL OR handed_over_at IS NOT NULL",
            name=op.f("shift_acceptance_check"),
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("shift_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("shift_pkey")),
        schema="guarding",
    )
    op.create_index(
        "shift_one_running",
        "shift",
        ["organisation_id", "airport"],
        unique=True,
        schema="guarding",
        postgresql_where=sa.text("handed_over_at IS NULL"),
    )
    op.create_index(
        "shift_started_idx",
        "shift",
        ["organisation_id", "airport", "started_at"],
        unique=False,
        schema="guarding",
    )
    op.create_table(
        "duty",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("post_id", sa.Uuid(), nullable=False),
        sa.Column("officer_id", sa.Uuid(), nullable=False),
        sa.Column("placed_by", sa.Uuid(), nullable=False),
        sa.Column("started_at", sa.DateTime(), nullable=False),
        sa.Column("ended_at", sa.DateTime(), nullable=True),
        sa.Column("ended_by", sa.Uuid(), nullable=True),
        sa.Column("note", sa.String(length=1000), nullable=True),
        sa.CheckConstraint(
            "ended_at IS NULL OR ended_at >= started_at", name=op.f("duty_order_check")
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("duty_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["post_id"],
            ["guarding.post.id"],
            name=op.f("duty_post_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("duty_pkey")),
        schema="guarding",
    )
    op.create_index(
        "duty_one_post_each",
        "duty",
        ["organisation_id", "officer_id"],
        unique=True,
        schema="guarding",
        postgresql_where=sa.text("ended_at IS NULL"),
    )
    op.create_index(
        op.f("guarding_duty_organisation_id_idx"),
        "duty",
        ["organisation_id"],
        unique=False,
        schema="guarding",
    )
    op.create_index(
        "duty_post_idx",
        "duty",
        ["post_id", "started_at"],
        unique=False,
        schema="guarding",
    )
    op.create_table(
        "round",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("airport", sa.String(length=4), nullable=False),
        sa.Column("patrol_id", sa.Uuid(), nullable=False),
        sa.Column("patrol_name", sa.String(length=80), nullable=False),
        sa.Column("officer_id", sa.Uuid(), nullable=False),
        sa.Column("started_at", sa.DateTime(), nullable=False),
        sa.Column("finished_at", sa.DateTime(), nullable=True),
        sa.Column("finished_by", sa.Uuid(), nullable=True),
        sa.Column("stopped_reason", sa.String(length=500), nullable=True),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("round_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["patrol_id"],
            ["guarding.patrol.id"],
            name=op.f("round_patrol_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("round_pkey")),
        schema="guarding",
    )
    op.create_index(
        "round_one_each",
        "round",
        ["organisation_id", "officer_id"],
        unique=True,
        schema="guarding",
        postgresql_where=sa.text("finished_at IS NULL"),
    )
    op.create_index(
        "round_patrol_idx",
        "round",
        ["patrol_id", "started_at"],
        unique=False,
        schema="guarding",
    )
    op.create_index(
        "round_started_idx",
        "round",
        ["organisation_id", "airport", "started_at"],
        unique=False,
        schema="guarding",
    )
    op.create_table(
        "round_point",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("round_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("result", sa.String(length=10), nullable=True),
        sa.Column("checked_at", sa.DateTime(), nullable=True),
        sa.CheckConstraint(
            "result IS NULL OR result IN ('ok', 'problem')",
            name=op.f("round_point_result_check"),
        ),
        sa.CheckConstraint(
            "(result IS NULL) = (checked_at IS NULL)",
            name=op.f("round_point_checked_check"),
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("round_point_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["round_id"],
            ["guarding.round.id"],
            name=op.f("round_point_round_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("round_point_pkey")),
        sa.UniqueConstraint("round_id", "position", name="round_point_position"),
        schema="guarding",
    )
    op.create_index(
        op.f("guarding_round_point_organisation_id_idx"),
        "round_point",
        ["organisation_id"],
        unique=False,
        schema="guarding",
    )
    op.create_table(
        "report",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("airport", sa.String(length=4), nullable=False),
        sa.Column("reference", sa.String(length=20), nullable=False),
        sa.Column("kind", sa.String(length=30), nullable=False),
        sa.Column("happened_at", sa.DateTime(), nullable=False),
        sa.Column("place", sa.String(length=120), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("action_taken", sa.Text(), nullable=True),
        sa.Column("round_point_id", sa.Uuid(), nullable=True),
        sa.Column("reported_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("incident_id", sa.String(length=100), nullable=True),
        sa.Column("closed_by", sa.Uuid(), nullable=True),
        sa.Column("closed_at", sa.DateTime(), nullable=True),
        sa.Column("outcome", sa.Text(), nullable=True),
        sa.Column("closed_alone", sa.String(length=500), nullable=True),
        sa.CheckConstraint(
            "kind IN ('prohibited_item', 'unattended_item', 'suspected_device', 'unauthorised_access', 'unlawful_interference', 'behaviour', 'detention', 'threat', 'damage', 'patrol', 'other')",
            name=op.f("report_kind_check"),
        ),
        sa.CheckConstraint(
            "(closed_at IS NULL) = (outcome IS NULL)", name=op.f("report_closing_check")
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("report_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["round_point_id"],
            ["guarding.round_point.id"],
            name=op.f("report_round_point_id_fkey"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("report_pkey")),
        sa.UniqueConstraint("organisation_id", "reference", name="report_reference"),
        sa.UniqueConstraint("round_point_id", name="report_round_point"),
        schema="guarding",
    )
    op.create_index(
        "report_by_idx",
        "report",
        ["organisation_id", "reported_by"],
        unique=False,
        schema="guarding",
    )
    op.create_index(
        "report_happened_idx",
        "report",
        ["organisation_id", "happened_at"],
        unique=False,
        schema="guarding",
    )
    op.create_table(
        "report_note",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column("report_id", sa.Uuid(), nullable=False),
        sa.Column("author_id", sa.Uuid(), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("report_note_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["report_id"],
            ["guarding.report.id"],
            name=op.f("report_note_report_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("report_note_pkey")),
        schema="guarding",
    )
    op.create_index(
        op.f("guarding_report_note_organisation_id_idx"),
        "report_note",
        ["organisation_id"],
        unique=False,
        schema="guarding",
    )
    op.create_index(
        "report_note_idx",
        "report_note",
        ["report_id", "created_at"],
        unique=False,
        schema="guarding",
    )


def downgrade() -> None:
    tables = (
        "report_note",
        "report",
        "round_point",
        "round",
        "duty",
        "shift",
        "report_counter",
        "post",
        "patrol",
        "workplace",
    )
    bind = op.get_bind()
    qualified = ", ".join(f'guarding."{name}"' for name in tables)
    bind.execute(sa.text(f"LOCK TABLE {qualified} IN ACCESS EXCLUSIVE MODE"))
    for name in tables:
        rows = sa.select(1).select_from(sa.table(name, schema="guarding"))
        if bind.scalar(sa.select(rows.exists())):
            raise RuntimeError(f"Downgrade refused. Guarding records exist in {name}.")

    for name in tables:
        op.drop_table(name, schema="guarding")
    op.execute("DROP SCHEMA guarding")
