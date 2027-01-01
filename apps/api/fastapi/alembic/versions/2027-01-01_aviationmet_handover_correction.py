"""aviationmet handover correction

Revision ID: metcorrection20270116
Revises: guarding20270115
Create Date: 2027-01-01 02:16:02.583980

"""

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision = "metcorrection20270116"
down_revision = "guarding20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "shift_handover_correction",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("handover_id", sa.String(length=100), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("names_until", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["handover_id"],
            ["aviationmet.shift_handover.id"],
            name=op.f("shift_handover_correction_handover_id_fkey"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("shift_handover_correction_pkey")),
        schema="aviationmet",
    )
    op.create_index(
        "shift_handover_correction_handover_idx",
        "shift_handover_correction",
        ["handover_id"],
        unique=False,
        schema="aviationmet",
    )

    op.execute(
        """
        CREATE TRIGGER shift_handover_correction_kept
          BEFORE UPDATE OR DELETE ON aviationmet.shift_handover_correction
          FOR EACH ROW
          EXECUTE FUNCTION aviationmet.shift_handover_is_kept('created_by', 'handover_id', 'text')
        """
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(
        "LOCK TABLE aviationmet.shift_handover_correction IN ACCESS EXCLUSIVE MODE"
    )
    if (
        op.get_bind()
        .execute(
            sa.text(
                "SELECT EXISTS (SELECT 1 FROM aviationmet.shift_handover_correction)"
            )
        )
        .scalar_one()
    ):
        raise RuntimeError(
            "Downgrade refused: handover corrections exist. Keep the schema."
        )
    op.drop_index(
        "shift_handover_correction_handover_idx",
        table_name="shift_handover_correction",
        schema="aviationmet",
    )
    op.drop_table("shift_handover_correction", schema="aviationmet")
