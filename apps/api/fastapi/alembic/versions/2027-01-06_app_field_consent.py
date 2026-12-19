"""What an app reads, asked once on first use (ADR-0072 decision 2, #2541).

Additive only. Adds two nullable columns to ``app_connection`` (``consent_fields``,
the list the consent screen showed, and ``consented_at``) and the table
``app_field_grant``: one row per field a person let an app read on one connection,
with ``withdrawn_at`` set when it is withdrawn. One open row per connection and
field is enforced by a partial unique index. No existing row changes: every
connection starts without consent, and apps that declare no fields never ask.

Revision ID: appfieldconsent20270106
Revises: auditappendonly20270105
Create Date: 2027-01-06
"""

import sqlalchemy as sa

from alembic import op

revision = "appfieldconsent20270106"
down_revision = "auditappendonly20270105"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "app_connection",
        sa.Column("consent_fields", sa.String(length=200), nullable=True),
    )
    op.add_column(
        "app_connection",
        sa.Column("consented_at", sa.DateTime(), nullable=True),
    )
    op.create_table(
        "app_field_grant",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("connection_id", sa.Uuid(), nullable=False),
        sa.Column("field", sa.String(length=20), nullable=False),
        sa.Column("granted_at", sa.DateTime(), nullable=False),
        sa.Column("withdrawn_at", sa.DateTime(), nullable=True),
        sa.CheckConstraint(
            "field IN ('email', 'photo', 'phone')",
            name=op.f("app_field_grant_ck_app_field_grant_field_check"),
        ),
        sa.ForeignKeyConstraint(
            ["connection_id"],
            ["app_connection.id"],
            name=op.f("app_field_grant_connection_id_fkey"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("app_field_grant_pkey")),
    )
    op.create_index(
        "uq_app_field_grant_open",
        "app_field_grant",
        ["connection_id", "field"],
        unique=True,
        postgresql_where=sa.text("withdrawn_at IS NULL"),
    )


def downgrade() -> None:
    op.drop_index("uq_app_field_grant_open", table_name="app_field_grant")
    op.drop_table("app_field_grant")
    op.drop_column("app_connection", "consented_at")
    op.drop_column("app_connection", "consent_fields")
