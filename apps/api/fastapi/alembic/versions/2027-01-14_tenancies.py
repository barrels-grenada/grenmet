"""Airport tenancies (ADR-0067, #1898). The bookings migration installed btree_gist.

Revision ID: tenancies20270114
Revises: casesactiondoneby20270114
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "tenancies20270114"
down_revision = "casesactiondoneby20270114"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE SCHEMA tenancies")
    op.create_table(
        "unit",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("code", sa.String(40), nullable=False),
        sa.Column("name", sa.String(160), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("site", sa.String(120), nullable=False),
        sa.Column("place", sa.String(200), nullable=False),
        sa.Column("size_m2", sa.Numeric(12, 2), nullable=True),
        sa.Column("in_use", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("organisation_id", "id", name="unit_org_id"),
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        sa.UniqueConstraint("organisation_id", "code", name="unit_org_code"),
        sa.CheckConstraint(
            "kind IN ('office','shop','counter','storage','cargo','land','other')",
            name="kind",
        ),
        sa.CheckConstraint("size_m2 > 0", name="size"),
        schema="tenancies",
    )
    op.create_table(
        "tenant",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("company_name", sa.String(200), nullable=False),
        sa.Column("activity", sa.String(240), nullable=False),
        sa.Column("contacts", sa.JSON(), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False),
        sa.Column("contact_revision", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("organisation_id", "id", name="tenant_org_id"),
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        schema="tenancies",
    )
    op.create_table(
        "tenancy",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("unit_id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("start_date", sa.Date(), nullable=False),
        sa.Column("end_date", sa.Date(), nullable=False),
        sa.Column("notice_days", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(12), nullable=False),
        sa.Column("end_reason", sa.String(500), nullable=True),
        sa.Column("ended_on", sa.Date(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("organisation_id", "id", name="tenancy_org_id"),
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id", "unit_id"],
            ["tenancies.unit.organisation_id", "tenancies.unit.id"],
            name="tenancy_unit_fk",
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id", "tenant_id"],
            ["tenancies.tenant.organisation_id", "tenancies.tenant.id"],
            name="tenancy_tenant_fk",
        ),
        sa.CheckConstraint("start_date < end_date", name="period"),
        sa.CheckConstraint("notice_days >= 0", name="notice"),
        sa.CheckConstraint(
            "status IN ('draft','active','ending','ended')", name="status"
        ),
        postgresql.ExcludeConstraint(
            ("unit_id", "="),
            (sa.text("daterange(start_date, end_date, '[)')"), "&&"),
            name="tenancy_no_overlap",
            using="gist",
            where=sa.text("status IN ('active', 'ending')"),
        ),
        schema="tenancies",
    )
    op.create_index(
        "tenancy_org_unit_idx",
        "tenancy",
        ["organisation_id", "unit_id"],
        schema="tenancies",
    )
    op.create_index(
        "tenancy_org_tenant_idx",
        "tenancy",
        ["organisation_id", "tenant_id"],
        schema="tenancies",
    )
    op.create_index("tenancy_end_idx", "tenancy", ["end_date"], schema="tenancies")
    op.create_table(
        "document",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("tenancy_id", sa.Uuid(), nullable=False),
        sa.Column("file_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("expiry_date", sa.Date(), nullable=True),
        sa.Column("withdrawn_at", sa.DateTime(), nullable=True),
        sa.Column("withdrawn_reason", sa.String(500), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id", "tenancy_id"],
            ["tenancies.tenancy.organisation_id", "tenancies.tenancy.id"],
            name="document_tenancy_fk",
        ),
        sa.CheckConstraint("kind IN ('agreement','insurance','other')", name="kind"),
        sa.CheckConstraint(
            "kind <> 'insurance' OR expiry_date IS NOT NULL", name="expiry"
        ),
        sa.CheckConstraint(
            "(withdrawn_at IS NULL) = (withdrawn_reason IS NULL)", name="withdrawal"
        ),
        schema="tenancies",
    )
    op.create_index(
        "document_expiry_idx", "document", ["expiry_date"], schema="tenancies"
    )
    op.create_index("document_file_idx", "document", ["file_id"], schema="tenancies")
    op.create_index(
        "document_org_tenancy_idx",
        "document",
        ["organisation_id", "tenancy_id"],
        schema="tenancies",
    )
    op.create_index(
        "document_file_once",
        "document",
        ["organisation_id", "tenancy_id", "file_id"],
        unique=True,
        schema="tenancies",
        postgresql_where=sa.text("withdrawn_at IS NULL"),
    )
    op.create_table(
        "template",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("lines", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("organisation_id", "id", name="template_org_id"),
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        schema="tenancies",
    )
    op.create_table(
        "handover",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("tenancy_id", sa.Uuid(), nullable=False),
        sa.Column("template_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(12), nullable=False),
        sa.Column("lines", sa.JSON(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("recorded_by", sa.Uuid(), nullable=True),
        sa.Column("officer", sa.String(120), nullable=True),
        sa.Column("representative", sa.String(120), nullable=True),
        sa.Column("confirmed_at", sa.DateTime(), nullable=True),
        sa.Column("confirmed_by", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id", "tenancy_id"],
            ["tenancies.tenancy.organisation_id", "tenancies.tenancy.id"],
            name="handover_tenancy_fk",
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id", "template_id"],
            ["tenancies.template.organisation_id", "tenancies.template.id"],
            name="handover_template_fk",
        ),
        sa.UniqueConstraint(
            "organisation_id", "tenancy_id", "kind", name="handover_org_tenancy_id_kind"
        ),
        sa.CheckConstraint("kind IN ('move-in','move-out')", name="kind"),
        sa.CheckConstraint(
            "num_nonnulls(confirmed_at, confirmed_by, officer, representative) IN (0, 4)",
            name="confirmation",
        ),
        schema="tenancies",
    )
    op.create_index(
        "handover_org_template_idx",
        "handover",
        ["organisation_id", "template_id"],
        schema="tenancies",
    )
    op.create_table(
        "issued_item",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("tenancy_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(12), nullable=False),
        sa.Column("number", sa.String(40), nullable=True),
        sa.Column("description", sa.String(160), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("issued_to", sa.String(120), nullable=False),
        sa.Column("issued_at", sa.DateTime(), nullable=False),
        sa.Column("returned_at", sa.DateTime(), nullable=True),
        sa.Column("lost_at", sa.DateTime(), nullable=True),
        sa.Column("lost_reason", sa.String(500), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id", "tenancy_id"],
            ["tenancies.tenancy.organisation_id", "tenancies.tenancy.id"],
            name="issued_item_tenancy_fk",
        ),
        sa.CheckConstraint("quantity > 0", name="quantity"),
        sa.CheckConstraint("kind IN ('key','equipment')", name="kind"),
        sa.CheckConstraint("kind <> 'key' OR number IS NOT NULL", name="key_number"),
        sa.CheckConstraint("number IS NULL OR quantity = 1", name="numbered_single"),
        sa.CheckConstraint("(lost_at IS NULL) = (lost_reason IS NULL)", name="loss"),
        schema="tenancies",
    )
    op.create_index(
        "issued_item_org_tenancy_idx",
        "issued_item",
        ["organisation_id", "tenancy_id"],
        schema="tenancies",
    )
    op.create_index(
        "issued_item_number_out",
        "issued_item",
        ["organisation_id", "number"],
        unique=True,
        schema="tenancies",
        postgresql_where=sa.text("returned_at IS NULL AND number IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_table("issued_item", schema="tenancies")
    op.drop_table("handover", schema="tenancies")
    op.drop_table("template", schema="tenancies")
    op.drop_table("document", schema="tenancies")
    op.drop_table("tenancy", schema="tenancies")
    op.drop_table("tenant", schema="tenancies")
    op.drop_table("unit", schema="tenancies")
    op.execute("DROP SCHEMA tenancies")
