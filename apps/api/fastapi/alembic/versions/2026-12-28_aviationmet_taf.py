"""Aviation met: the TAF lifecycle table (#4101).

Additive: one new table ``aviationmet.taf`` (a TAF, AMD or CNL message, with its
authorship, check, issue and lead-time record). Nothing existing changes.

Revision ID: aviationmettaf20261224
Revises: forecastverification20261224
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "aviationmettaf20261224"
down_revision = "forecastverification20261224"
branch_labels = None
depends_on = None

SCHEMA = "aviationmet"
_STATUSES = "'draft', 'checked', 'issued', 'cancelled', 'superseded', 'discarded'"
_TYPES = "'TAF', 'AMD', 'CNL'"


def upgrade() -> None:
    op.create_table(
        "taf",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("message_type", sa.String(3), nullable=False),
        sa.Column("aerodrome", sa.String(4), nullable=False),
        sa.Column("valid_from", sa.DateTime(), nullable=False),
        sa.Column("valid_to", sa.DateTime(), nullable=False),
        sa.Column("forecast", postgresql.JSONB(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("supersedes_id", sa.String(100), nullable=True),
        sa.Column("reason", sa.String(300), nullable=True),
        sa.Column("delta", postgresql.JSONB(), nullable=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("drafted_by", sa.Uuid(), nullable=False),
        sa.Column("checked_by", sa.Uuid(), nullable=True),
        sa.Column("checked_at", sa.DateTime(), nullable=True),
        sa.Column("issued_by", sa.Uuid(), nullable=True),
        sa.Column("issued_at", sa.DateTime(), nullable=True),
        sa.Column("lead_time_minutes", sa.Integer(), nullable=True),
        sa.Column("issued_text", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("taf_organisation_id_fkey"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["supersedes_id"],
            [f"{SCHEMA}.taf.id"],
            name=op.f("taf_supersedes_id_fkey"),
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint(f"status IN ({_STATUSES})", name=op.f("taf_status_check")),
        sa.CheckConstraint(
            f"message_type IN ({_TYPES})", name=op.f("taf_message_type_check")
        ),
        sa.CheckConstraint(
            "char_length(aerodrome) = 4", name=op.f("taf_aerodrome_check")
        ),
        sa.CheckConstraint("valid_to > valid_from", name=op.f("taf_validity_check")),
        sa.CheckConstraint(
            "(message_type = 'TAF') = (supersedes_id IS NULL)",
            name=op.f("taf_supersedes_type_check"),
        ),
        sa.CheckConstraint(
            "supersedes_id IS NULL OR supersedes_id <> id",
            name=op.f("taf_supersedes_other_check"),
        ),
        sa.CheckConstraint(
            "status <> 'draft' OR (checked_by IS NULL AND issued_by IS NULL)",
            name=op.f("taf_draft_unsigned_check"),
        ),
        sa.CheckConstraint(
            "issued_by IS NULL OR issued_by <> checked_by",
            name=op.f("taf_two_person_check"),
        ),
        sa.CheckConstraint(
            "message_type = 'CNL' OR status NOT IN ('checked', 'issued', 'superseded', 'cancelled') OR checked_by IS NOT NULL",
            name=op.f("taf_checked_signed_check"),
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "taf_organisation_status_idx",
        "taf",
        ["organisation_id", "status"],
        schema=SCHEMA,
    )
    op.create_index(
        "taf_aerodrome_issued_idx",
        "taf",
        ["organisation_id", "aerodrome", "issued_at"],
        schema=SCHEMA,
    )
    op.create_index(
        "taf_one_open_amendment",
        "taf",
        ["supersedes_id"],
        unique=True,
        schema=SCHEMA,
        postgresql_where=sa.text(
            "message_type = 'AMD' AND status IN ('draft', 'checked')"
        ),
    )


def downgrade() -> None:
    op.drop_table("taf", schema=SCHEMA)
