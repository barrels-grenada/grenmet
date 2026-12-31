"""Case engine: who marked a corrective action done, and everyone who ever did.

``done_by`` is the person behind the present "done"; ``doer_ids`` keeps every person
who marked the action done or owned it then, also after it is opened again. None of
them may check the action. The audit trail cannot answer this: it loses the actor
when an account is deleted.

Additive. Rows that are already done keep an empty ``done_by``, so they are opened and
marked done again before anybody checks them. Their owner goes into ``doer_ids`` here:
once opened again the action can be handed on, and nothing else would still say whose
work it was.

Revision ID: casesactiondoneby20270114
Revises: opslogdailyreport20270114
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "casesactiondoneby20270114"
down_revision = "opslogdailyreport20270114"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "action", sa.Column("done_by", sa.Uuid(), nullable=True), schema="cases"
    )
    op.add_column(
        "action",
        sa.Column(
            "doer_ids",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default="[]",
        ),
        schema="cases",
    )
    op.execute(
        "UPDATE cases.action SET doer_ids = jsonb_build_array(owner_user_id::text) "
        "WHERE status IN ('done', 'verified')"
    )


def downgrade() -> None:
    op.drop_column("action", "doer_ids", schema="cases")
    op.drop_column("action", "done_by", schema="cases")
