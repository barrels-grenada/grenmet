"""Organisation keys, vehicles and defect history."""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision = "fleet20270114"
down_revision = "storesbudgetrequests20270114"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE SCHEMA fleet")
    op.create_table(
        "vehicle",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column(
            "organisation_id",
            sa.String(100),
            sa.ForeignKey("org.organisation.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("number", sa.String(40), nullable=False),
        sa.Column("name", sa.String(160), nullable=False),
        sa.Column("kind", sa.String(24), nullable=False),
        sa.Column("registration", sa.String(80), nullable=True),
        sa.Column("home_place", sa.String(160), nullable=False),
        sa.Column("asset_code", sa.String(100), nullable=True),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("blocked_reason", sa.Text(), nullable=True),
        sa.Column("block_id", sa.Uuid(), nullable=True),
        sa.Column("blocked_at", sa.DateTime(), nullable=True),
        sa.Column("released_at", sa.DateTime(), nullable=True),
        sa.Column("service_due_on", sa.Date(), nullable=True),
        sa.Column("licence_until", sa.Date(), nullable=True),
        sa.Column("insurance_until", sa.Date(), nullable=True),
        sa.Column("service_stage", sa.Integer(), nullable=False),
        sa.Column("licence_stage", sa.Integer(), nullable=False),
        sa.Column("insurance_stage", sa.Integer(), nullable=False),
        sa.UniqueConstraint("organisation_id", "id", name="uq_vehicle_org_id"),
        sa.CheckConstraint("(status='blocked') = (block_id IS NOT NULL)", name="block"),
        sa.CheckConstraint(
            "status IN ('in_service','blocked','retired')", name="status"
        ),
        sa.CheckConstraint(
            "kind IN ('car','van','bus','motorcycle','truck','tractor','fire_vehicle','trailer','other')",
            name="kind",
        ),
        schema="fleet",
    )
    op.create_index(
        "ix_vehicle_status_kind",
        "vehicle",
        ["organisation_id", "status", "kind"],
        schema="fleet",
    )
    op.create_index(
        "ix_vehicle_kind", "vehicle", ["organisation_id", "kind"], schema="fleet"
    )
    op.create_index(
        "ix_vehicle_service_due_on",
        "vehicle",
        ["organisation_id", "service_due_on"],
        schema="fleet",
    )
    op.create_index(
        "ix_vehicle_licence_until",
        "vehicle",
        ["organisation_id", "licence_until"],
        schema="fleet",
    )
    op.create_index(
        "ix_vehicle_insurance_until",
        "vehicle",
        ["organisation_id", "insurance_until"],
        schema="fleet",
    )
    op.create_index(
        "ix_vehicle_number",
        "vehicle",
        ["organisation_id", sa.text("lower(number)")],
        schema="fleet",
        unique=True,
    )
    op.create_table(
        "key",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column(
            "organisation_id",
            sa.String(100),
            sa.ForeignKey("org.organisation.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("number", sa.String(40), nullable=False),
        sa.Column("opens", sa.Text(), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("vehicle_id", sa.Uuid(), nullable=True),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("holder_user_id", sa.Uuid(), nullable=True),
        sa.Column("holder_name", sa.String(160), nullable=True),
        sa.Column("holder_company", sa.String(160), nullable=True),
        sa.Column("offered_to", sa.Uuid(), nullable=True),
        sa.Column("offered_at", sa.DateTime(), nullable=True),
        sa.Column("offer_id", sa.Uuid(), nullable=True),
        sa.Column("out_since", sa.DateTime(), nullable=True),
        sa.Column("due_back_at", sa.DateTime(), nullable=True),
        sa.Column("signed_out_by", sa.Uuid(), nullable=True),
        sa.Column("loan_id", sa.Uuid(), nullable=True),
        sa.Column("reminded_due", sa.DateTime(), nullable=True),
        sa.ForeignKeyConstraint(
            ["organisation_id", "vehicle_id"],
            ["fleet.vehicle.organisation_id", "fleet.vehicle.id"],
            name="fk_key_vehicle_id",
        ),
        sa.UniqueConstraint("organisation_id", "id", name="uq_key_org_id"),
        sa.CheckConstraint("status IN ('in','out','lost','retired')", name="status"),
        sa.CheckConstraint(
            "(status='out' AND out_since IS NOT NULL AND ((holder_user_id IS NOT NULL AND holder_name IS NULL AND holder_company IS NULL) OR (holder_user_id IS NULL AND holder_name IS NOT NULL AND holder_company IS NOT NULL))) OR (status<>'out' AND holder_user_id IS NULL AND holder_name IS NULL AND holder_company IS NULL)",
            name="holder",
        ),
        sa.CheckConstraint(
            "(offered_to IS NULL AND offered_at IS NULL AND offer_id IS NULL) OR "
            "(status='out' AND holder_user_id IS NOT NULL AND offered_to IS NOT NULL "
            "AND offered_at IS NOT NULL AND offer_id IS NOT NULL AND offered_to <> holder_user_id)",
            name="offer",
        ),
        schema="fleet",
    )
    op.create_index(
        "ix_key_offered_to", "key", ["organisation_id", "offered_to"], schema="fleet"
    )
    op.create_index(
        "ix_key_status", "key", ["organisation_id", "status"], schema="fleet"
    )
    op.create_index(
        "ix_key_holder_user_id",
        "key",
        ["organisation_id", "holder_user_id"],
        schema="fleet",
    )
    op.create_index(
        "ix_key_due_back_at", "key", ["organisation_id", "due_back_at"], schema="fleet"
    )
    op.create_index(
        "ix_key_vehicle_id", "key", ["organisation_id", "vehicle_id"], schema="fleet"
    )
    op.create_index(
        "ix_key_number",
        "key",
        ["organisation_id", sa.text("lower(number)")],
        schema="fleet",
        unique=True,
    )
    op.create_table(
        "key_event",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column(
            "organisation_id",
            sa.String(100),
            sa.ForeignKey("org.organisation.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("key_id", sa.Uuid(), nullable=False),
        sa.Column("loan_id", sa.Uuid(), nullable=True),
        sa.Column("action", sa.String(24), nullable=False),
        sa.Column("holder_user_id", sa.Uuid(), nullable=True),
        sa.Column("holder_name", sa.String(160), nullable=True),
        sa.Column("holder_company", sa.String(160), nullable=True),
        sa.Column("recorded_by", sa.Uuid(), nullable=False),
        sa.Column("recorded_at", sa.DateTime(), nullable=False),
        sa.Column("client_key", sa.Uuid(), nullable=True),
        sa.Column("request_hash", sa.String(64), nullable=True),
        sa.Column("client_time", sa.DateTime(), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("offered_to", sa.Uuid(), nullable=True),
        sa.Column("holder_removed_at", sa.DateTime(), nullable=True),
        sa.ForeignKeyConstraint(
            ["organisation_id", "key_id"],
            ["fleet.key.organisation_id", "fleet.key.id"],
            name="fk_key_event_key_id",
        ),
        sa.CheckConstraint(
            "action IN ('signed_out','offered','declined','withdrawn','handed_over','taken_back','reported_lost','found','changed','retired')",
            name="action",
        ),
        schema="fleet",
    )
    op.create_index(
        "ix_key_event_key_id_recorded_at",
        "key_event",
        ["organisation_id", "key_id", "recorded_at"],
        schema="fleet",
    )
    op.create_index(
        "ix_key_event_loan_id_action_recorded_at",
        "key_event",
        ["organisation_id", "loan_id", "action", "recorded_at"],
        schema="fleet",
    )
    op.create_table(
        "vehicle_event",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column(
            "organisation_id",
            sa.String(100),
            sa.ForeignKey("org.organisation.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("vehicle_id", sa.Uuid(), nullable=False),
        sa.Column("action", sa.String(24), nullable=False),
        sa.Column("recorded_by", sa.Uuid(), nullable=False),
        sa.Column("recorded_at", sa.DateTime(), nullable=False),
        sa.Column("client_key", sa.Uuid(), nullable=True),
        sa.Column("request_hash", sa.String(64), nullable=True),
        sa.Column("client_time", sa.DateTime(), nullable=True),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("date_field", sa.String(24), nullable=True),
        sa.Column("old_date", sa.Date(), nullable=True),
        sa.Column("new_date", sa.Date(), nullable=True),
        sa.ForeignKeyConstraint(
            ["organisation_id", "vehicle_id"],
            ["fleet.vehicle.organisation_id", "fleet.vehicle.id"],
            name="fk_vehicle_event_vehicle_id",
        ),
        sa.CheckConstraint(
            "action IN ('blocked','released','retired','dates_changed','changed')",
            name="action",
        ),
        schema="fleet",
    )
    op.create_index(
        "ix_vehicle_event_vehicle_id_recorded_at",
        "vehicle_event",
        ["organisation_id", "vehicle_id", "recorded_at"],
        schema="fleet",
    )
    op.create_table(
        "vehicle_check",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column(
            "organisation_id",
            sa.String(100),
            sa.ForeignKey("org.organisation.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("vehicle_id", sa.Uuid(), nullable=False),
        sa.Column("checked_by", sa.Uuid(), nullable=False),
        sa.Column("received_at", sa.DateTime(), nullable=False),
        sa.Column("effective_at", sa.DateTime(), nullable=False),
        sa.Column("check_day", sa.Date(), nullable=True),
        sa.Column("client_key", sa.Uuid(), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("client_time", sa.DateTime(), nullable=False),
        sa.Column("list_version", sa.Integer(), nullable=False),
        sa.Column("odometer_km", sa.Integer(), nullable=True),
        sa.Column("odometer_corrected", sa.Boolean(), nullable=False),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("answers", JSONB(), nullable=False),
        sa.Column("result", sa.String(16), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id", "vehicle_id"],
            ["fleet.vehicle.organisation_id", "fleet.vehicle.id"],
            name="fk_vehicle_check_vehicle_id",
        ),
        sa.UniqueConstraint("organisation_id", "id", name="uq_vehicle_check_org_id"),
        sa.CheckConstraint("result IN ('passed','faults','failed')", name="result"),
        schema="fleet",
    )
    op.create_index(
        "ix_vehicle_check_vehicle_id_effective_at",
        "vehicle_check",
        ["organisation_id", "vehicle_id", "effective_at"],
        schema="fleet",
    )
    op.create_index(
        "ix_vehicle_check_check_day_vehicle_id_effective_at",
        "vehicle_check",
        ["organisation_id", "check_day", "vehicle_id", "effective_at"],
        schema="fleet",
    )
    op.create_index(
        "ix_vehicle_check_vehicle_id_odometer_km",
        "vehicle_check",
        ["organisation_id", "vehicle_id", "odometer_km"],
        schema="fleet",
    )
    op.create_table(
        "defect",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column(
            "organisation_id",
            sa.String(100),
            sa.ForeignKey("org.organisation.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("vehicle_id", sa.Uuid(), nullable=False),
        sa.Column("check_id", sa.Uuid(), nullable=True),
        sa.Column("point", sa.String(64), nullable=True),
        sa.Column("safety", sa.Boolean(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("reported_by", sa.Uuid(), nullable=False),
        sa.Column("reported_at", sa.DateTime(), nullable=False),
        sa.Column("client_key", sa.Uuid(), nullable=True),
        sa.Column("request_hash", sa.String(64), nullable=True),
        sa.Column("client_time", sa.DateTime(), nullable=True),
        sa.Column("note", sa.Text(), nullable=False),
        sa.Column("repaired_by", sa.Uuid(), nullable=True),
        sa.Column("repaired_at", sa.DateTime(), nullable=True),
        sa.Column("repair_note", sa.Text(), nullable=True),
        sa.Column("request_id", sa.Uuid(), nullable=True),
        sa.Column("work_order_requests", sa.Integer(), nullable=False),
        sa.Column("work_order_id", sa.String(100), nullable=True),
        sa.Column("work_order_number", sa.String(100), nullable=True),
        sa.Column("work_order_status", sa.String(40), nullable=False),
        sa.Column("work_order_version", sa.BigInteger(), nullable=True),
        sa.Column("work_order_repaired_by", sa.Uuid(), nullable=True),
        sa.Column("work_order_repaired_at", sa.DateTime(), nullable=True),
        sa.Column(
            "work_order_repairs",
            JSONB(),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column("work_order_reason", sa.Text(), nullable=True),
        sa.ForeignKeyConstraint(
            ["organisation_id", "vehicle_id"],
            ["fleet.vehicle.organisation_id", "fleet.vehicle.id"],
            name="fk_defect_vehicle_id",
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id", "check_id"],
            ["fleet.vehicle_check.organisation_id", "fleet.vehicle_check.id"],
            name="fk_defect_check_id",
        ),
        sa.CheckConstraint("status IN ('open','repaired')", name="status"),
        sa.CheckConstraint("work_order_status ~ '^[a-z_]+$'", name="work_order_status"),
        schema="fleet",
    )
    op.create_index(
        "ix_defect_vehicle_id_status_safety",
        "defect",
        ["organisation_id", "vehicle_id", "status", "safety"],
        schema="fleet",
    )
    op.create_index(
        "ix_defect_status_safety_reported_at",
        "defect",
        ["organisation_id", "status", "safety", "reported_at"],
        schema="fleet",
    )
    op.create_index(
        "ix_defect_check_id", "defect", ["organisation_id", "check_id"], schema="fleet"
    )
    op.create_index(
        "uq_defect_open_point",
        "defect",
        ["organisation_id", "vehicle_id", "point"],
        schema="fleet",
        unique=True,
        postgresql_where=sa.text("status = 'open'"),
    )
    op.create_table(
        "key_with_tenant",
        sa.Column(
            "organisation_id",
            sa.String(100),
            sa.ForeignKey("org.organisation.id", ondelete="CASCADE"),
            primary_key=True,
            nullable=False,
        ),
        sa.Column("item_id", sa.String(100), primary_key=True, nullable=False),
        sa.Column("number", sa.String(40), nullable=False),
        sa.Column("tenancy_id", sa.String(100), nullable=False),
        sa.Column("out_at", sa.DateTime(), nullable=True),
        sa.Column("back_at", sa.DateTime(), nullable=True),
        schema="fleet",
    )
    op.create_index(
        "ix_key_with_tenant_number",
        "key_with_tenant",
        ["organisation_id", sa.text("lower(number)")],
        schema="fleet",
    )
    op.create_table(
        "phone_request",
        sa.Column(
            "organisation_id",
            sa.String(100),
            sa.ForeignKey("org.organisation.id", ondelete="CASCADE"),
            primary_key=True,
            nullable=False,
        ),
        sa.Column("client_key", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("result_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        schema="fleet",
    )
    op.create_index(
        "ix_phone_request_created_at",
        "phone_request",
        ["organisation_id", "created_at"],
        schema="fleet",
    )


def downgrade() -> None:
    op.drop_table("phone_request", schema="fleet")
    op.drop_table("key_with_tenant", schema="fleet")
    op.drop_table("defect", schema="fleet")
    op.drop_table("vehicle_check", schema="fleet")
    op.drop_table("vehicle_event", schema="fleet")
    op.drop_table("key_event", schema="fleet")
    op.drop_table("key", schema="fleet")
    op.drop_table("vehicle", schema="fleet")
    op.execute("DROP SCHEMA fleet")
