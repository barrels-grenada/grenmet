"""cap alert signing status (#914, ADR-0089)

Revision ID: capsigningstatus20270103
Revises: capdeliveryretry20261231
Create Date: 2026-12-17

Additive: two booleans on cap.alert. ``signed`` is true when the published XML
carries a verified signature; ``signing_failed`` is true when signing was
configured but failed and an emergency publish or cancellation went out
unsigned. Existing rows were never signed (no environment sets a signing key),
so both default to false.
"""

import sqlalchemy as sa

from alembic import op

revision = "capsigningstatus20270103"
down_revision = "capdeliveryretry20261231"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "alert",
        sa.Column("signed", sa.Boolean(), nullable=False, server_default=sa.false()),
        schema="cap",
    )
    op.add_column(
        "alert",
        sa.Column(
            "signing_failed", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
        schema="cap",
    )


def downgrade() -> None:
    op.drop_column("alert", "signing_failed", schema="cap")
    op.drop_column("alert", "signed", schema="cap")
