"""The conditions for an access pass, and when a revoked card came back (#1888)

Revision ID: passconditions20270115
Revises: fleetvehiclechange20270115
Create Date: 2027-01-15

Additive: a table for published conditions and two nullable card columns.
"""

import sqlalchemy as sa

from alembic import op

revision = "passconditions20270115"
down_revision = "fleetvehiclechange20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "conditions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("published_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("organisation_id", "version"),
        schema="passes",
    )
    op.add_column(
        "access_pass",
        sa.Column("collected_at", sa.DateTime(), nullable=True),
        schema="passes",
    )
    op.add_column(
        "access_pass",
        sa.Column("previous_valid_to", sa.Date(), nullable=True),
        schema="passes",
    )


def downgrade() -> None:
    bind = op.get_bind()
    # Keep writes out between the counts and the drops.
    bind.execute(
        sa.text(
            "LOCK TABLE passes.access_pass, passes.conditions IN ACCESS EXCLUSIVE MODE"
        )
    )
    found = {
        "published conditions": bind.execute(
            sa.text("SELECT count(*) FROM passes.conditions")
        ).scalar_one(),
        "card return times": bind.execute(
            sa.text(
                "SELECT count(*) FROM passes.access_pass WHERE collected_at IS NOT NULL"
            )
        ).scalar_one(),
        "saved last days": bind.execute(
            sa.text(
                "SELECT count(*) FROM passes.access_pass WHERE previous_valid_to IS NOT NULL"
            )
        ).scalar_one(),
    }
    present = [f"{label} {count}" for label, count in found.items() if count]
    if present:
        raise RuntimeError("Downgrade refused. Found " + ", ".join(present) + ".")

    op.drop_column("access_pass", "previous_valid_to", schema="passes")
    op.drop_column("access_pass", "collected_at", schema="passes")
    op.drop_table("conditions", schema="passes")
