"""Pin ``search_path`` on the three append-only guard functions (#2196).

Expand only: ``ALTER FUNCTION ... SET search_path`` on existing functions, no body,
table, trigger or row changes. The downgrade resets the setting.

Each function only raises an exception and names no table, type or function, so
the path is ``pg_catalog, pg_temp``: a temporary object can never stand in for a
real one.
"""

from alembic import op

revision = "wxproducts_0009"
down_revision = "wxproducts_0008"
branch_labels = None
depends_on = None

FUNCTIONS = (
    "public.authored_product_revisions_append_only()",
    "public.aviation_draft_revisions_append_only()",
    "public.tropical_system_changes_append_only()",
)


def upgrade() -> None:
    for function in FUNCTIONS:
        op.execute(f"ALTER FUNCTION {function} SET search_path = pg_catalog, pg_temp")


def downgrade() -> None:
    for function in FUNCTIONS:
        op.execute(f"ALTER FUNCTION {function} RESET search_path")
