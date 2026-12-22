"""Operations log shift handover and open items (#1875).

Additive only: a new ``opslog.handover`` table and four nullable columns on
``opslog.entry``. Nothing existing changes.

Revision ID: opsloghandover20270111
Revises: pinfunctionsearchpath20270111
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "opsloghandover20270111"
down_revision = "pinfunctionsearchpath20270111"
branch_labels = None
depends_on = None

SCHEMA = "opslog"


def upgrade() -> None:
    for name, column_type in (
        ("follow_up_at", sa.DateTime()),
        ("follow_up_by", sa.Uuid()),
        ("follow_up_closed_at", sa.DateTime()),
        ("follow_up_closed_by", sa.Uuid()),
    ):
        op.add_column(
            "entry", sa.Column(name, column_type, nullable=True), schema=SCHEMA
        )
    op.create_table(
        "handover",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("log_id", sa.String(100), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("log_name", sa.String(80), nullable=False),
        sa.Column("period_from", sa.DateTime(), nullable=False),
        sa.Column("period_to", sa.DateTime(), nullable=False),
        sa.Column("previous_period_to", sa.DateTime(), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("items", postgresql.JSONB(), nullable=False),
        sa.Column("counts", postgresql.JSONB(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("acknowledged_by", sa.Uuid(), nullable=True),
        sa.Column("acknowledged_at", sa.DateTime(), nullable=True),
        sa.Column("acknowledger_saw_private", sa.Boolean(), nullable=True),
        sa.Column("withdrawn_by", sa.Uuid(), nullable=True),
        sa.Column("withdrawn_at", sa.DateTime(), nullable=True),
        sa.ForeignKeyConstraint(
            ["log_id"],
            [f"{SCHEMA}.log.id"],
            name=op.f("handover_log_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("handover_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "period_to > period_from", name=op.f("handover_period_check")
        ),
        sa.CheckConstraint(
            "note IS NULL OR char_length(note) BETWEEN 1 AND 2000",
            name=op.f("handover_note_check"),
        ),
        sa.CheckConstraint(
            "(acknowledged_at IS NULL) = (acknowledged_by IS NULL)",
            name=op.f("handover_acknowledgement_check"),
        ),
        sa.CheckConstraint(
            "acknowledged_at IS NULL OR withdrawn_at IS NULL",
            name=op.f("handover_withdrawal_check"),
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "handover_log_created_idx",
        "handover",
        ["log_id", "created_at"],
        schema=SCHEMA,
    )
    op.create_index(
        op.f("opslog_handover_organisation_id_idx"),
        "handover",
        ["organisation_id"],
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_table("handover", schema=SCHEMA)
    for name in (
        "follow_up_closed_by",
        "follow_up_closed_at",
        "follow_up_by",
        "follow_up_at",
    ):
        op.drop_column("entry", name, schema=SCHEMA)
