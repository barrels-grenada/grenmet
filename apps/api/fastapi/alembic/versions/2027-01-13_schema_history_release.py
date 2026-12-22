"""Record which release last migrated the other five databases (#2073).

``schema_release_head``, ``schema_known_revision`` and ``schema_contract_floor`` do this
for the main history only, and images that are already released read them, so they stay
as they are. This one table, in the main database, holds the same three facts for the
weather products, wxwatch, eRegister, janitorial and transport histories
(``src/operations/schema_release.py``). Only the migration role writes it: the runtime
role's write privileges, granted by default privileges at creation, are revoked here and
again by ``infra/postgres/grant-api-runtime.sh``. Additive: one new table.

Revision ID: schemahistoryrelease20270113
Revises: hrprofilephotoremove20270112
"""

import sqlalchemy as sa

from alembic import op

revision = "schemahistoryrelease20270113"
down_revision = "hrprofilephotoremove20270112"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "schema_history_release",
        sa.Column("history", sa.String(32), primary_key=True),
        sa.Column("revision", sa.String(64), primary_key=True),
        sa.Column("is_head", sa.Boolean(), nullable=False),
        sa.Column("is_floor", sa.Boolean(), nullable=False),
        schema="public",
    )
    op.execute(
        """
        DO $$
        DECLARE r record;
        BEGIN
          FOR r IN
            SELECT DISTINCT grantee
            FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND table_name = 'schema_history_release'
              AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE')
              AND grantee <> current_user
          LOOP
            EXECUTE format(
              'REVOKE INSERT, UPDATE, DELETE ON public.schema_history_release FROM %s',
              CASE WHEN r.grantee = 'PUBLIC' THEN 'PUBLIC' ELSE quote_ident(r.grantee) END
            );
          END LOOP;
        END $$;
        """
    )


def downgrade() -> None:
    op.drop_table("schema_history_release", schema="public")
