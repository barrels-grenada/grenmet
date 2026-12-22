"""Pin ``search_path`` on the three area-default functions (#2196).

Expand only: ``ALTER FUNCTION ... SET search_path`` on existing functions, no body,
table, trigger or row changes. The downgrade resets the setting.

``janitorial_area_defaults`` reads ``buildings`` and ``sites`` and calls the two
other functions without a schema; all live in ``public``, so the path is
``pg_catalog, public, pg_temp``. The other two use only built-ins and get
``pg_catalog, pg_temp``. ``pg_temp`` is last so a temporary object never stands in
for a real one.
"""

from alembic import op

revision = "janitorial_0009"
down_revision = "janitorial_0008"
branch_labels = None
depends_on = None

FUNCTIONS = (
    ("public.janitorial_area_defaults()", "pg_catalog, public, pg_temp"),
    ("public.janitorial_cleanliness_level(text)", "pg_catalog, pg_temp"),
    ("public.janitorial_space_type(text)", "pg_catalog, pg_temp"),
)


def upgrade() -> None:
    for function, path in FUNCTIONS:
        op.execute(f"ALTER FUNCTION {function} SET search_path = {path}")


def downgrade() -> None:
    for function, _path in FUNCTIONS:
        op.execute(f"ALTER FUNCTION {function} RESET search_path")
