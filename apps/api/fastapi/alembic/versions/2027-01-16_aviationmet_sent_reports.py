"""Aviation met: which METARs, SPECIs and TAFs left the office.

Additive: three new tables and two triggers. ``sent_report`` holds what staff say
they sent, ``found_report`` what the public aviation weather site showed, and
``report_lookup`` when that site answered. The first two are never deleted, and
only who made a ``sent_report`` may be removed, once ``names_until`` has passed.

Revision ID: aviationmetsent20270116
Revises: aviationmethandover20270115
"""

import sqlalchemy as sa

from alembic import op

revision = "aviationmetsent20270116"
down_revision = "aviationmethandover20270115"
branch_labels = None
depends_on = None

SCHEMA = "aviationmet"
_KINDS = "kind IN ('METAR', 'SPECI', 'TAF')"


def upgrade() -> None:
    op.create_table(
        "sent_report",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("aerodrome", sa.String(4), nullable=False),
        sa.Column("kind", sa.String(5), nullable=False),
        sa.Column("for_at", sa.DateTime(), nullable=False),
        sa.Column("channel", sa.String(10), nullable=False),
        sa.Column("sent_at", sa.DateTime(), nullable=True),
        sa.Column("replaces_id", sa.String(100), nullable=True),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("names_until", sa.DateTime(), nullable=False),
        sa.CheckConstraint(_KINDS, name=op.f("sent_report_kind_check")),
        sa.CheckConstraint(
            "channel IN ('edis', 'atc', 'other')",
            name=op.f("sent_report_channel_check"),
        ),
        sa.CheckConstraint(
            "sent_at IS NOT NULL OR replaces_id IS NOT NULL",
            name=op.f("sent_report_sent_first_check"),
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("sent_report_organisation_id_fkey"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["replaces_id"],
            [f"{SCHEMA}.sent_report.id"],
            name=op.f("sent_report_replaces_id_fkey"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("replaces_id", name=op.f("sent_report_replaces_id_key")),
        schema=SCHEMA,
    )
    op.create_index(
        "sent_report_first_key",
        "sent_report",
        ["organisation_id", "aerodrome", "kind", "for_at", "channel"],
        unique=True,
        schema=SCHEMA,
        postgresql_where=sa.text("replaces_id IS NULL"),
    )
    op.create_index(
        "sent_report_time_idx",
        "sent_report",
        ["organisation_id", "for_at"],
        schema=SCHEMA,
    )
    op.create_table(
        "found_report",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("aerodrome", sa.String(4), nullable=False),
        sa.Column("kind", sa.String(5), nullable=False),
        sa.Column("for_at", sa.DateTime(), nullable=False),
        sa.Column("text", sa.String(1000), nullable=False),
        sa.Column("received_at", sa.DateTime(), nullable=True),
        sa.Column("found_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint(_KINDS, name=op.f("found_report_kind_check")),
        sa.UniqueConstraint(
            "aerodrome",
            "kind",
            "for_at",
            "text",
            name=op.f("found_report_aerodrome_key"),
        ),
        schema=SCHEMA,
    )
    op.create_table(
        "report_lookup",
        sa.Column("aerodrome", sa.String(4), nullable=False),
        sa.Column("list", sa.String(5), nullable=False),
        sa.Column("answered_since", sa.DateTime(), nullable=False),
        sa.Column("answered_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint(
            "aerodrome", "list", "answered_since", name=op.f("report_lookup_pkey")
        ),
        sa.CheckConstraint(
            "list IN ('metar', 'taf')", name=op.f("report_lookup_list_check")
        ),
        schema=SCHEMA,
    )
    # The handover's rule: no delete, and only the named column can be emptied.
    op.execute(
        """
        CREATE TRIGGER sent_report_kept
          BEFORE UPDATE OR DELETE ON aviationmet.sent_report
          FOR EACH ROW
          EXECUTE FUNCTION aviationmet.shift_handover_is_kept('created_by')
        """
    )
    op.execute(
        """
        CREATE FUNCTION aviationmet.found_report_is_append_only() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
        BEGIN
          RAISE EXCEPTION 'aviationmet.found_report is append-only';
        END;
        $$
        """
    )
    op.execute(
        """
        CREATE TRIGGER found_report_append_only
          BEFORE UPDATE OR DELETE ON aviationmet.found_report
          FOR EACH ROW EXECUTE FUNCTION aviationmet.found_report_is_append_only()
        """
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(
        "LOCK TABLE aviationmet.found_report, aviationmet.sent_report IN ACCESS EXCLUSIVE MODE"
    )
    recorded = (
        op.get_bind()
        .execute(
            sa.text(
                "SELECT EXISTS (SELECT 1 FROM aviationmet.sent_report)"
                " OR EXISTS (SELECT 1 FROM aviationmet.found_report)"
            )
        )
        .scalar_one()
    )
    if recorded:
        raise RuntimeError("Downgrade refused: sent reports exist. Keep the schema.")
    op.execute("DROP TRIGGER found_report_append_only ON aviationmet.found_report")
    op.execute("DROP FUNCTION aviationmet.found_report_is_append_only()")
    op.execute("DROP TRIGGER sent_report_kept ON aviationmet.sent_report")
    op.drop_table("report_lookup", schema=SCHEMA)
    op.drop_table("found_report", schema=SCHEMA)
    op.drop_table("sent_report", schema=SCHEMA)
