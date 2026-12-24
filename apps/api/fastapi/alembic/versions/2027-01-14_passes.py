"""Airport access passes and visitor returns (#1888)."""

import sqlalchemy as sa

from alembic import op

revision = "passes20270114"
down_revision = "tenancies20270114"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE SCHEMA IF NOT EXISTS passes")
    op.create_table(
        "level",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("code", sa.String(40), nullable=False),
        sa.Column("label", sa.String(100), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("max_months", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            ondelete="CASCADE",
            name="level_organisation_id_fkey",
        ),
        sa.UniqueConstraint(
            "organisation_id", "code", name="level_organisation_id_key"
        ),
        schema="passes",
    )

    op.create_table(
        "access_pass",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("applicant_id", sa.Uuid(), nullable=True),
        sa.Column("applicant_name", sa.String(160), nullable=True),
        sa.Column("company", sa.String(160), nullable=True),
        sa.Column("phone", sa.String(30), nullable=True),
        sa.Column("action", sa.String(24), nullable=False),
        sa.Column("note", sa.String(500), nullable=True),
        sa.Column("previous_id", sa.Uuid(), nullable=True),
        sa.Column("level_code", sa.String(40), nullable=False),
        sa.Column("level", sa.String(100), nullable=False),
        sa.Column("conditions_version", sa.String(80), nullable=True),
        sa.Column("agreed_at", sa.DateTime(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("reason", sa.String(500), nullable=True),
        sa.Column("number", sa.String(40), nullable=True),
        sa.Column("valid_from", sa.Date(), nullable=True),
        sa.Column("valid_to", sa.Date(), nullable=True),
        sa.Column("second_allowed", sa.Boolean(), nullable=False),
        sa.Column("issued_by", sa.Uuid(), nullable=True),
        sa.Column("issued_at", sa.DateTime(), nullable=True),
        sa.Column("reminded_30", sa.Boolean(), nullable=False),
        sa.Column("reminded_7", sa.Boolean(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            ondelete="CASCADE",
            name="access_pass_organisation_id_fkey",
        ),
        sa.UniqueConstraint(
            "organisation_id", "number", name="access_pass_organisation_id_key"
        ),
        sa.ForeignKeyConstraint(
            ["previous_id"],
            ["passes.access_pass.id"],
            name="access_pass_previous_id_fkey",
        ),
        sa.CheckConstraint(
            "valid_from <= valid_to", name=op.f("access_pass_date_order_check")
        ),
        sa.CheckConstraint(
            "status IN ('submitted', 'changes_requested', 'approved', 'refused', 'issued', "
            "'expired', 'lost', 'revoked', 'returned', 'replaced')",
            name=op.f("access_pass_status_check"),
        ),
        schema="passes",
    )
    op.create_index(
        "ix_passes_holder",
        "access_pass",
        ["applicant_id", "organisation_id"],
        schema="passes",
    )
    op.create_index(
        "ix_passes_queue",
        "access_pass",
        ["organisation_id", "status", "created_at"],
        schema="passes",
    )
    op.create_index(
        "ix_passes_expiry",
        "access_pass",
        ["status", "valid_to"],
        schema="passes",
    )
    op.create_index(
        "ix_passes_previous",
        "access_pass",
        ["previous_id"],
        schema="passes",
    )
    op.create_index(
        "uq_passes_successor",
        "access_pass",
        ["previous_id"],
        unique=True,
        postgresql_where=sa.text("issued_at IS NOT NULL"),
        schema="passes",
    )
    op.create_table(
        "visitor_pass",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("visitor", sa.String(160), nullable=False),
        sa.Column("company", sa.String(160), nullable=False),
        sa.Column("host", sa.String(160), nullable=False),
        sa.Column("escort", sa.String(160), nullable=False),
        sa.Column("issued_at", sa.DateTime(), nullable=False),
        sa.Column("valid_until", sa.DateTime(), nullable=False),
        sa.Column("returned_at", sa.DateTime(), nullable=True),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            ondelete="CASCADE",
            name="visitor_pass_organisation_id_fkey",
        ),
        schema="passes",
    )
    op.create_index(
        "ix_passes_overdue",
        "visitor_pass",
        ["organisation_id", "returned_at", "valid_until"],
        schema="passes",
    )


def downgrade() -> None:
    op.drop_table("visitor_pass", schema="passes")
    op.drop_table("access_pass", schema="passes")
    op.drop_table("level", schema="passes")
    op.execute("DROP SCHEMA passes")
