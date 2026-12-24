"""Public requests: settings, requests, their history and found items (#1892).

Additive: a new ``requests`` schema. Nothing existing changes.

Revision ID: requests20270114
Revises: rostersharedkeys20270113
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "requests20270114"
down_revision = "rostersharedkeys20270113"
branch_labels = None
depends_on = None

SCHEMA = "requests"


def upgrade() -> None:
    op.execute(f"CREATE SCHEMA IF NOT EXISTS {SCHEMA}")
    op.create_table(
        "settings",
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("open_kinds", postgresql.JSONB(), nullable=False),
        sa.Column("airports", postgresql.JSONB(), nullable=False),
        sa.Column("teams", postgresql.JSONB(), nullable=False),
        sa.Column("retention_days", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("organisation_id", name="settings_pkey"),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name="settings_organisation_id_fkey",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "retention_days BETWEEN 90 AND 730",
            name=op.f("settings_retention_days_check"),
        ),
        schema=SCHEMA,
    )
    op.create_table(
        "request",
        sa.Column("id", sa.String(40), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("reference", sa.String(20), nullable=False),
        sa.Column("site_key", sa.String(40), nullable=False),
        sa.Column("request_key", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("state", sa.String(20), nullable=False),
        sa.Column("airport", sa.String(80), nullable=True),
        sa.Column("name", sa.String(120), nullable=True),
        sa.Column("email", sa.String(320), nullable=True),
        sa.Column("sender_hash", sa.String(64), nullable=True),
        sa.Column("phone", sa.String(40), nullable=True),
        sa.Column("details", postgresql.JSONB(), nullable=True),
        sa.Column("assignee_user_id", sa.Uuid(), nullable=True),
        sa.Column("team", sa.String(80), nullable=True),
        sa.Column("promised_days", sa.Integer(), nullable=False),
        sa.Column("mails_at", sa.DateTime(), nullable=True),
        sa.Column("closed_at", sa.DateTime(), nullable=True),
        sa.Column("contact_removed_at", sa.DateTime(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("state_changed_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id", name="request_pkey"),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name="request_organisation_id_fkey",
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("reference", name="request_reference_key"),
        sa.UniqueConstraint("id", "organisation_id", name="request_id_key"),
        sa.UniqueConstraint("site_key", "request_key", name="request_site_key_key"),
        sa.CheckConstraint(
            "kind IN ('lost_property', 'assistance', 'feedback', 'filming', "
            "'late_opening', 'cold_storage')",
            name=op.f("request_kind_check"),
        ),
        sa.CheckConstraint(
            "state IN ('new', 'in_progress', 'waiting_for_sender', 'done', 'declined')",
            name=op.f("request_state_check"),
        ),
        sa.CheckConstraint(
            "(state IN ('done', 'declined')) = (closed_at IS NOT NULL)",
            name=op.f("request_closed_check"),
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "request_inbox_idx",
        "request",
        ["organisation_id", "state", "created_at"],
        schema=SCHEMA,
    )
    op.create_index(
        "request_email_idx", "request", ["email", "organisation_id"], schema=SCHEMA
    )
    op.create_index(
        "request_sender_idx",
        "request",
        ["organisation_id", "sender_hash", "created_at"],
        schema=SCHEMA,
    )
    op.create_index(
        "request_recent_idx",
        "request",
        ["organisation_id", "created_at"],
        schema=SCHEMA,
    )
    op.create_index(
        "request_mails_idx",
        "request",
        ["organisation_id", "mails_at"],
        schema=SCHEMA,
        postgresql_where=sa.text("mails_at IS NOT NULL"),
    )
    op.create_index(
        "request_closed_idx",
        "request",
        ["closed_at"],
        schema=SCHEMA,
        postgresql_where=sa.text("contact_removed_at IS NULL"),
    )
    op.create_index(
        "request_untouched_idx",
        "request",
        ["updated_at"],
        schema=SCHEMA,
        postgresql_where=sa.text("contact_removed_at IS NULL"),
    )
    op.create_table(
        "request_event",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("request_id", sa.String(40), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("action", sa.String(20), nullable=False),
        sa.Column("actor_user_id", sa.Uuid(), nullable=True),
        sa.Column("text", sa.Text(), nullable=True),
        sa.Column("sent_to_sender", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id", name="request_event_pkey"),
        sa.ForeignKeyConstraint(
            ["request_id", "organisation_id"],
            [f"{SCHEMA}.request.id", f"{SCHEMA}.request.organisation_id"],
            name="request_event_request_id_fkey",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "action IN ('received', 'started', 'waiting', 'completed', 'declined', "
            "'approved', 'refused', 'reopened', 'assigned', 'note', 'contact_removed')",
            name=op.f("request_event_action_check"),
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "request_event_request_idx",
        "request_event",
        ["request_id", "organisation_id", "id"],
        schema=SCHEMA,
    )
    op.create_table(
        "found_item",
        sa.Column("id", sa.String(40), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("reference", sa.String(20), nullable=False),
        sa.Column("category", sa.String(20), nullable=False),
        sa.Column("description", sa.String(500), nullable=True),
        sa.Column("found_on", sa.Date(), nullable=False),
        sa.Column("place_found", sa.String(200), nullable=False),
        sa.Column("airport", sa.String(80), nullable=True),
        sa.Column("storage_place", sa.String(120), nullable=False),
        sa.Column("state", sa.String(20), nullable=False),
        sa.Column("request_id", sa.String(40), nullable=True),
        sa.Column("recorded_by", sa.Uuid(), nullable=False),
        sa.Column("handed_over_to", sa.String(120), nullable=True),
        sa.Column("identity_checked", sa.Boolean(), nullable=False),
        sa.Column("disposal_note", sa.String(500), nullable=True),
        sa.Column("released_at", sa.DateTime(), nullable=True),
        sa.Column("released_by", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id", name="found_item_pkey"),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name="found_item_organisation_id_fkey",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["request_id", "organisation_id"],
            [f"{SCHEMA}.request.id", f"{SCHEMA}.request.organisation_id"],
            name="found_item_request_id_fkey",
        ),
        sa.UniqueConstraint("reference", name="found_item_reference_key"),
        sa.CheckConstraint(
            "category IN ('bag', 'clothing', 'document', 'electronics', 'jewellery', "
            "'keys', 'other')",
            name=op.f("found_item_category_check"),
        ),
        sa.CheckConstraint(
            "state IN ('stored', 'matched', 'handed_over', 'disposed')",
            name=op.f("found_item_state_check"),
        ),
        sa.CheckConstraint(
            "state <> 'matched' OR request_id IS NOT NULL",
            name=op.f("found_item_matched_check"),
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "found_item_list_idx",
        "found_item",
        ["organisation_id", "state", "found_on"],
        schema=SCHEMA,
    )
    op.create_index(
        "found_item_request_idx",
        "found_item",
        ["request_id", "organisation_id"],
        schema=SCHEMA,
    )
    op.create_index(
        "found_item_removal_idx",
        "found_item",
        ["released_at"],
        schema=SCHEMA,
        postgresql_where=sa.text("description IS NOT NULL"),
    )


def downgrade() -> None:
    for table in ("found_item", "request_event", "request", "settings"):
        op.drop_table(table, schema=SCHEMA)
    op.execute(f"DROP SCHEMA IF EXISTS {SCHEMA}")
