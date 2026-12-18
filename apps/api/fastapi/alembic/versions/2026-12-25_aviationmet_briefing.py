"""Aviation met: briefing record and SIGMET coordination log (#4103).

Additive: two new tables and their triggers. Each row is insert only and is kept
two years: the database refuses UPDATE, and refuses DELETE until ``retain_until``.

Revision ID: aviationmetbriefing20261225
Revises: eventsscanfollowups20261223
"""

import sqlalchemy as sa

from alembic import op

revision = "aviationmetbriefing20261225"
down_revision = "eventsscanfollowups20261223"
branch_labels = None
depends_on = None

SCHEMA = "aviationmet"
_CHANNELS = "'in_person', 'phone', 'radio', 'email'"


def upgrade() -> None:
    op.create_table(
        "briefing",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("recipient_type", sa.String(20), nullable=False),
        sa.Column("recipient_name", sa.String(120), nullable=False),
        sa.Column("aerodrome", sa.String(4), nullable=True),
        sa.Column("channel", sa.String(20), nullable=False),
        sa.Column("briefed_at", sa.DateTime(), nullable=False),
        sa.Column("summary", sa.Text(), nullable=False),
        sa.Column("briefed_by", sa.Uuid(), nullable=False),
        sa.Column("retain_until", sa.DateTime(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint(
            "recipient_type IN ('pilot', 'airline', 'atc', 'airport', 'other')",
            name=op.f("briefing_recipient_type_check"),
        ),
        sa.CheckConstraint(
            f"channel IN ({_CHANNELS})", name=op.f("briefing_channel_check")
        ),
        sa.CheckConstraint(
            "aerodrome IS NULL OR char_length(aerodrome) = 4",
            name=op.f("briefing_aerodrome_check"),
        ),
        sa.CheckConstraint(
            "retain_until > briefed_at", name=op.f("briefing_retention_check")
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("briefing_organisation_id_fkey"),
            ondelete="RESTRICT",
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "briefing_organisation_time_idx",
        "briefing",
        ["organisation_id", "briefed_at"],
        schema=SCHEMA,
    )
    op.create_table(
        "sigmet_coordination",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("fir", sa.String(4), nullable=False),
        sa.Column("sigmet_ref", sa.String(40), nullable=False),
        sa.Column("counterpart", sa.String(120), nullable=False),
        sa.Column("direction", sa.String(20), nullable=False),
        sa.Column("channel", sa.String(20), nullable=False),
        sa.Column("coordinated_at", sa.DateTime(), nullable=False),
        sa.Column("note", sa.Text(), nullable=False),
        sa.Column("logged_by", sa.Uuid(), nullable=False),
        sa.Column("retain_until", sa.DateTime(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint(
            "direction IN ('outbound', 'inbound')",
            name=op.f("sigmet_coordination_direction_check"),
        ),
        sa.CheckConstraint(
            f"channel IN ({_CHANNELS})", name=op.f("sigmet_coordination_channel_check")
        ),
        sa.CheckConstraint(
            "char_length(fir) = 4", name=op.f("sigmet_coordination_fir_check")
        ),
        sa.CheckConstraint(
            "retain_until > coordinated_at",
            name=op.f("sigmet_coordination_retention_check"),
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("sigmet_coordination_organisation_id_fkey"),
            ondelete="RESTRICT",
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "sigmet_coordination_organisation_time_idx",
        "sigmet_coordination",
        ["organisation_id", "coordinated_at"],
        schema=SCHEMA,
    )
    for table, trigger in (
        ("briefing", "briefing_retained"),
        ("sigmet_coordination", "sigmet_coordination_retained"),
    ):
        op.execute(
            f"""
            CREATE FUNCTION aviationmet.{table}_is_retained() RETURNS trigger AS $$
            BEGIN
              IF TG_OP = 'UPDATE' THEN
                RAISE EXCEPTION 'aviationmet.{table} rows cannot be changed';
              END IF;
              IF OLD.retain_until > (now() AT TIME ZONE 'utc') THEN
                RAISE EXCEPTION 'aviationmet.{table} rows are kept until retain_until';
              END IF;
              RETURN OLD;
            END;
            $$ LANGUAGE plpgsql;
            CREATE TRIGGER {trigger}
              BEFORE UPDATE OR DELETE ON aviationmet.{table}
              FOR EACH ROW EXECUTE FUNCTION aviationmet.{table}_is_retained();
            """
        )


def downgrade() -> None:
    for table, trigger in (
        ("briefing", "briefing_retained"),
        ("sigmet_coordination", "sigmet_coordination_retained"),
    ):
        op.execute(f"DROP TRIGGER {trigger} ON aviationmet.{table}")
        op.execute(f"DROP FUNCTION aviationmet.{table}_is_retained()")
    op.drop_table("sigmet_coordination", schema=SCHEMA)
    op.drop_table("briefing", schema=SCHEMA)
