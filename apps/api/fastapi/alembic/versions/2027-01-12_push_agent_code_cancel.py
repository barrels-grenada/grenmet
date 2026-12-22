"""Cancel an unused push agent pairing code (#4652).

Additive only: two nullable columns on ``org.push_agent_pairing_code``.

Revision ID: pushcodecancel20270112
Revises: opsloghandover20270111
"""

import sqlalchemy as sa

from alembic import op

revision = "pushcodecancel20270112"
down_revision = "opsloghandover20270111"
branch_labels = None
depends_on = None

TABLE = "push_agent_pairing_code"
SCHEMA = "org"
USER_FK = "push_agent_pairing_code_cancelled_by_user_id_fkey"


def upgrade() -> None:
    op.add_column(
        TABLE, sa.Column("cancelled_at", sa.DateTime(), nullable=True), schema=SCHEMA
    )
    op.add_column(
        TABLE,
        sa.Column("cancelled_by_user_id", sa.Uuid(), nullable=True),
        schema=SCHEMA,
    )
    op.create_foreign_key(
        USER_FK,
        TABLE,
        "user",
        ["cancelled_by_user_id"],
        ["id"],
        source_schema=SCHEMA,
        ondelete="SET NULL",
    )


def downgrade() -> None:
    op.drop_constraint(USER_FK, TABLE, schema=SCHEMA, type_="foreignkey")
    op.drop_column(TABLE, "cancelled_by_user_id", schema=SCHEMA)
    op.drop_column(TABLE, "cancelled_at", schema=SCHEMA)
