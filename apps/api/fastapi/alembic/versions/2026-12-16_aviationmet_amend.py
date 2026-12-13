"""Aviation met: amend an issued warning, discard a draft (#2884).

Additive for the data: ``warning.supersedes_id`` (the issued warning an amendment
replaces), the ``superseded`` and ``discarded`` statuses, a check that a warning does
not supersede itself, and a partial unique index so an issued warning has at most one
open amendment (a draft or checked warning). Existing rows are untouched.

The status check is the only drop in this file. It widens the list that
``aviationmet20261209`` created (no row is removed, and the previous release never
writes ``superseded`` or ``discarded``), so it is declared as the contract step for
that expand, dated after it. The DROP and ADD run in one transaction on a small table.

Revision ID: aviationmetamend20261210
Revises: hremploymentrostersplits20261217
"""

import sqlalchemy as sa

from alembic import op

revision = "aviationmetamend20261210"
down_revision = "hremploymentrostersplits20261217"
branch_labels = None
depends_on = None
CONTRACT = {"expand_revision": "aviationmet20261209", "contract_after": "2026-12-16"}

SCHEMA = "aviationmet"
_OLD = "'draft', 'checked', 'issued', 'cancelled', 'expired'"
_NEW = "'draft', 'checked', 'issued', 'cancelled', 'expired', 'superseded', 'discarded'"


def upgrade() -> None:
    op.add_column(
        "warning",
        sa.Column("supersedes_id", sa.String(100), nullable=True),
        schema=SCHEMA,
    )
    op.create_foreign_key(
        # migration-safety: the warning table is small and the new column is NULL in every row
        op.f("warning_supersedes_id_fkey"),
        "warning",
        "warning",
        ["supersedes_id"],
        ["id"],
        source_schema=SCHEMA,
        referent_schema=SCHEMA,
        ondelete="RESTRICT",
    )
    op.drop_constraint(
        op.f("warning_status_check"), "warning", schema=SCHEMA, type_="check"
    )
    op.create_check_constraint(
        op.f("warning_status_check"),
        "warning",
        f"status IN ({_NEW})",
        schema=SCHEMA,
    )
    op.create_check_constraint(
        op.f("warning_supersedes_other_check"),
        "warning",
        "supersedes_id IS NULL OR supersedes_id <> id",
        schema=SCHEMA,
    )
    op.create_index(
        # migration-safety: the warning table is small and the column is NULL in every row
        "warning_one_open_amendment",
        "warning",
        ["supersedes_id"],
        unique=True,
        schema=SCHEMA,
        postgresql_where=sa.text("status IN ('draft', 'checked')"),
    )


def downgrade() -> None:
    op.drop_index("warning_one_open_amendment", table_name="warning", schema=SCHEMA)
    op.drop_constraint(
        op.f("warning_supersedes_other_check"),
        "warning",
        schema=SCHEMA,
        type_="check",
    )
    # A superseded warning was issued, so it ends as 'expired'. A discarded draft was
    # abandoned on purpose; 'cancelled' is the terminal status the old shape has for
    # that, and mapping it back to 'draft' would resurrect it as a live draft.
    op.execute(
        "UPDATE aviationmet.warning SET status = 'expired' WHERE status = 'superseded'"
    )
    op.execute(
        "UPDATE aviationmet.warning SET status = 'cancelled' WHERE status = 'discarded'"
    )
    op.drop_constraint(
        op.f("warning_status_check"), "warning", schema=SCHEMA, type_="check"
    )
    op.create_check_constraint(
        op.f("warning_status_check"),
        "warning",
        f"status IN ({_OLD})",
        schema=SCHEMA,
    )
    op.drop_constraint(
        op.f("warning_supersedes_id_fkey"),
        "warning",
        schema=SCHEMA,
        type_="foreignkey",
    )
    op.drop_column("warning", "supersedes_id", schema=SCHEMA)
