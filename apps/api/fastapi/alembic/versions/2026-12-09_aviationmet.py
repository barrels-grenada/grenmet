"""Aviation met: aerodrome and wind-shear warnings with a transmission log (#2884).

Additive: a new ``aviationmet`` schema with two tables. Nothing existing changes.
Hand-written so every constraint and index name is explicit.

Revision ID: aviationmet20261209
Revises: clockkeys20261211
"""

import sqlalchemy as sa

from alembic import op

revision = "aviationmet20261209"
down_revision = "clockkeys20261211"
branch_labels = None
depends_on = None

SCHEMA = "aviationmet"
_ORG = "org.organisation.id"
_KINDS = "'aerodrome', 'wind_shear'"
_STATUSES = "'draft', 'checked', 'issued', 'cancelled', 'expired'"
_PHENOMENA = (
    "'thunderstorm', 'hail', 'heavy_rain', 'tropical_cyclone', "
    "'strong_surface_wind', 'gusts', 'squall', 'sandstorm', 'duststorm', "
    "'freezing_precipitation', 'snow', 'frost', 'wind_shear'"
)
_TRENDS = "'intensifying', 'weakening', 'no_change'"
_CHANNELS = "'ops_feed', 'aftn', 'email'"
_ACTIONS = "'issue', 'cancel'"
_RESULTS = "'queued', 'sent', 'failed'"


def upgrade() -> None:
    op.execute(f"CREATE SCHEMA IF NOT EXISTS {SCHEMA}")
    op.create_table(
        "warning",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("aerodrome", sa.String(4), nullable=False),
        sa.Column("phenomenon", sa.String(30), nullable=False),
        sa.Column("observed", sa.Boolean(), nullable=False),
        sa.Column("trend", sa.String(20), nullable=False),
        sa.Column("wind_speed_kt", sa.Integer(), nullable=True),
        sa.Column("gust_kt", sa.Integer(), nullable=True),
        sa.Column("wind_direction_deg", sa.Integer(), nullable=True),
        sa.Column("runway", sa.String(10), nullable=True),
        sa.Column("remarks", sa.String(300), nullable=True),
        sa.Column("valid_from", sa.DateTime(), nullable=False),
        sa.Column("valid_to", sa.DateTime(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("drafted_by", sa.Uuid(), nullable=False),
        sa.Column("checked_by", sa.Uuid(), nullable=True),
        sa.Column("checked_at", sa.DateTime(), nullable=True),
        sa.Column("issued_by", sa.Uuid(), nullable=True),
        sa.Column("issued_at", sa.DateTime(), nullable=True),
        sa.Column("issue_day", sa.Date(), nullable=True),
        sa.Column("sequence", sa.Integer(), nullable=True),
        sa.Column("issued_text", sa.Text(), nullable=True),
        sa.Column("cancel_sequence", sa.Integer(), nullable=True),
        sa.Column("cancel_text", sa.Text(), nullable=True),
        sa.Column("cancelled_by", sa.Uuid(), nullable=True),
        sa.Column("cancelled_at", sa.DateTime(), nullable=True),
        sa.Column("cancel_reason", sa.String(300), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            [_ORG],
            name=op.f("warning_organisation_id_fkey"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint(
            "organisation_id",
            "aerodrome",
            "kind",
            "issue_day",
            "sequence",
            name="warning_sequence",
        ),
        sa.CheckConstraint(f"kind IN ({_KINDS})", name=op.f("warning_kind_check")),
        sa.CheckConstraint(
            f"status IN ({_STATUSES})", name=op.f("warning_status_check")
        ),
        sa.CheckConstraint(
            f"phenomenon IN ({_PHENOMENA})", name=op.f("warning_phenomenon_check")
        ),
        sa.CheckConstraint(f"trend IN ({_TRENDS})", name=op.f("warning_trend_check")),
        sa.CheckConstraint(
            "char_length(aerodrome) = 4", name=op.f("warning_aerodrome_check")
        ),
        sa.CheckConstraint(
            "valid_to > valid_from", name=op.f("warning_validity_check")
        ),
        sa.CheckConstraint(
            "(kind = 'wind_shear') = (phenomenon = 'wind_shear')",
            name=op.f("warning_kind_phenomenon_check"),
        ),
        sa.CheckConstraint(
            "status <> 'draft' OR (checked_by IS NULL AND issued_by IS NULL)",
            name=op.f("warning_draft_unsigned_check"),
        ),
        sa.CheckConstraint(
            "issued_by IS NULL OR issued_by <> checked_by",
            name=op.f("warning_two_person_check"),
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "warning_organisation_status_idx",
        "warning",
        ["organisation_id", "status"],
        schema=SCHEMA,
    )

    op.create_table(
        "transmission",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("warning_id", sa.String(100), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("action", sa.String(20), nullable=False),
        sa.Column("channel", sa.String(20), nullable=False),
        sa.Column("sent_at", sa.DateTime(), nullable=False),
        sa.Column("result", sa.String(20), nullable=False),
        sa.Column("detail", sa.String(300), nullable=True),
        sa.ForeignKeyConstraint(
            ["warning_id"],
            [f"{SCHEMA}.warning.id"],
            name=op.f("transmission_warning_id_fkey"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            [_ORG],
            name=op.f("transmission_organisation_id_fkey"),
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint(
            f"channel IN ({_CHANNELS})", name=op.f("transmission_channel_check")
        ),
        sa.CheckConstraint(
            f"action IN ({_ACTIONS})", name=op.f("transmission_action_check")
        ),
        sa.CheckConstraint(
            f"result IN ({_RESULTS})", name=op.f("transmission_result_check")
        ),
        schema=SCHEMA,
    )
    op.create_index(
        op.f("aviationmet_transmission_warning_id_idx"),
        "transmission",
        ["warning_id"],
        schema=SCHEMA,
    )
    op.create_index(
        op.f("aviationmet_transmission_organisation_id_idx"),
        "transmission",
        ["organisation_id"],
        schema=SCHEMA,
    )
    # The transmission log is a regulated record: no UPDATE or DELETE, even by
    # the application role (same pattern as payments.ledger_entry).
    op.execute(
        """
        CREATE FUNCTION aviationmet.transmission_is_append_only() RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'aviationmet.transmission is append-only';
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER transmission_append_only
          BEFORE UPDATE OR DELETE ON aviationmet.transmission
          FOR EACH ROW EXECUTE FUNCTION aviationmet.transmission_is_append_only();
        """
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER transmission_append_only ON aviationmet.transmission")
    op.execute("DROP FUNCTION aviationmet.transmission_is_append_only()")
    op.drop_table("transmission", schema=SCHEMA)
    op.drop_table("warning", schema=SCHEMA)
    op.execute(f"DROP SCHEMA IF EXISTS {SCHEMA}")
