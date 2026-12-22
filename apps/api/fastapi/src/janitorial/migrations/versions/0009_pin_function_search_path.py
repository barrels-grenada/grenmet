"""Pin ``search_path`` on the three area-default functions (#2196).

Expand only: no table, trigger or row changes, and the trigger is not re-created.
All three functions end up pinned to exactly ``pg_catalog, pg_temp``.

``janitorial_space_type`` and ``janitorial_cleanliness_level`` use built-ins only,
so ``ALTER FUNCTION ... SET search_path`` is enough. ``janitorial_area_defaults``
named ``buildings``, ``sites`` and the two helpers without a schema; it is restated
with ``CREATE OR REPLACE FUNCTION`` (same signature, return type, language and
logic; the only changes are the ``public.`` qualifiers and the pinned path). The
function keeps its identity, so ``areas_defaults`` stays attached. The downgrade
restores the previous body without a setting and resets the others.
"""

from alembic import op

revision = "janitorial_0009"
down_revision = "janitorial_0008"
branch_labels = None
depends_on = None

PATH = "pg_catalog, pg_temp"

FUNCTIONS = (
    "public.janitorial_cleanliness_level(text)",
    "public.janitorial_space_type(text)",
)

AREA_DEFAULTS_PINNED = """
        CREATE OR REPLACE FUNCTION public.janitorial_area_defaults()
        RETURNS trigger LANGUAGE plpgsql
        SET search_path = pg_catalog, pg_temp AS $fn$
        BEGIN
          IF NEW.code IS NULL THEN
            NEW.code := (
              SELECT s.code FROM public.buildings b JOIN public.sites s ON s.id = b.site_id
              WHERE b.id = NEW.building_id
            ) || '-A' || lpad(NEW.id::text, 4, '0');
          END IF;
          IF NEW.space_type IS NULL THEN
            NEW.space_type := public.janitorial_space_type(NEW.name);
            IF NEW.cleanliness_level IS NULL THEN
              NEW.cleanliness_level := public.janitorial_cleanliness_level(NEW.space_type);
            END IF;
          END IF;
          RETURN NEW;
        END
        $fn$;
"""

# The definition from 0002_reference_people.py, without a setting.
AREA_DEFAULTS_PREVIOUS = """
        CREATE OR REPLACE FUNCTION janitorial_area_defaults()
        RETURNS trigger LANGUAGE plpgsql AS $fn$
        BEGIN
          IF NEW.code IS NULL THEN
            NEW.code := (
              SELECT s.code FROM buildings b JOIN sites s ON s.id = b.site_id
              WHERE b.id = NEW.building_id
            ) || '-A' || lpad(NEW.id::text, 4, '0');
          END IF;
          IF NEW.space_type IS NULL THEN
            NEW.space_type := janitorial_space_type(NEW.name);
            IF NEW.cleanliness_level IS NULL THEN
              NEW.cleanliness_level := janitorial_cleanliness_level(NEW.space_type);
            END IF;
          END IF;
          RETURN NEW;
        END
        $fn$;
"""


def upgrade() -> None:
    op.execute(AREA_DEFAULTS_PINNED)  # migration-safety: no destructive ops
    for function in FUNCTIONS:
        op.execute(f"ALTER FUNCTION {function} SET search_path = {PATH}")


def downgrade() -> None:
    for function in FUNCTIONS:
        op.execute(f"ALTER FUNCTION {function} RESET search_path")
    op.execute(AREA_DEFAULTS_PREVIOUS)  # migration-safety: no destructive ops
