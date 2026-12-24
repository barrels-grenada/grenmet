"""Aviation met: the Met Office shift handover.

Additive: two new tables, one trigger function and its triggers. A row is never
changed or deleted, with one exception: who signed may be removed once
``names_until`` has passed. The facts have no end date.

Revision ID: aviationmethandover20270115
Revises: fleet20270114
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "aviationmethandover20270115"
down_revision = "fleet20270114"
branch_labels = None
depends_on = None

SCHEMA = "aviationmet"
#: Table to the column that names who signed.
_SIGNED = {
    "shift_handover": "created_by",
    "shift_handover_acceptance": "accepted_by",
}


def upgrade() -> None:
    op.create_table(
        "shift_handover",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("corrects_id", sa.String(100), nullable=True),
        sa.Column("shift_code", sa.String(20), nullable=False),
        sa.Column("shift_title", sa.String(60), nullable=False),
        sa.Column("period_from", sa.DateTime(), nullable=False),
        sa.Column("period_to", sa.DateTime(), nullable=False),
        sa.Column("lines", postgresql.JSONB(), nullable=False),
        sa.Column("notes", postgresql.JSONB(), nullable=False),
        sa.Column("items", postgresql.JSONB(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("names_until", sa.DateTime(), nullable=False),
        sa.CheckConstraint(
            "period_to > period_from", name=op.f("shift_handover_period_check")
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("shift_handover_organisation_id_fkey"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["corrects_id"],
            [f"{SCHEMA}.shift_handover.id"],
            name=op.f("shift_handover_corrects_id_fkey"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("corrects_id", name=op.f("shift_handover_corrects_id_key")),
        schema=SCHEMA,
    )
    op.create_index(
        "shift_handover_organisation_time_idx",
        "shift_handover",
        ["organisation_id", "created_at"],
        schema=SCHEMA,
    )
    op.create_table(
        "shift_handover_acceptance",
        sa.Column("handover_id", sa.String(100), primary_key=True),
        sa.Column("remark", sa.Text(), nullable=True),
        sa.Column("accepted_by", sa.Uuid(), nullable=True),
        sa.Column("accepted_at", sa.DateTime(), nullable=False),
        sa.Column("names_until", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["handover_id"],
            [f"{SCHEMA}.shift_handover.id"],
            name=op.f("shift_handover_acceptance_handover_id_fkey"),
            ondelete="RESTRICT",
        ),
        schema=SCHEMA,
    )
    # The trigger's argument is the one column that may be emptied after names_until.
    op.execute(
        """
        CREATE FUNCTION aviationmet.shift_handover_is_kept() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
        BEGIN
          IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'aviationmet.% rows are never deleted', TG_TABLE_NAME;
          END IF;
          IF to_jsonb(NEW) IS DISTINCT FROM
             to_jsonb(OLD) || jsonb_build_object(TG_ARGV[0], NULL) THEN
            RAISE EXCEPTION 'aviationmet.% rows cannot be changed', TG_TABLE_NAME;
          END IF;
          IF OLD.names_until > (now() AT TIME ZONE 'utc') THEN
            RAISE EXCEPTION 'aviationmet.% names are kept until names_until',
              TG_TABLE_NAME;
          END IF;
          RETURN NEW;
        END;
        $$
        """
    )
    for table, signer in _SIGNED.items():
        op.execute(
            f"""
            CREATE TRIGGER {table}_kept
              BEFORE UPDATE OR DELETE ON aviationmet.{table}
              FOR EACH ROW
              EXECUTE FUNCTION aviationmet.shift_handover_is_kept('{signer}')
            """
        )


def downgrade() -> None:
    for table in _SIGNED:
        op.execute(f"DROP TRIGGER {table}_kept ON aviationmet.{table}")
    op.execute("DROP FUNCTION aviationmet.shift_handover_is_kept()")
    op.drop_table("shift_handover_acceptance", schema=SCHEMA)
    op.drop_table("shift_handover", schema=SCHEMA)
