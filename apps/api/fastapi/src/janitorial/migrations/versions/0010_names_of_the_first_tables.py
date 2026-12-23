"""Give the keys of the first eight tables one name everywhere (#2196).

``0001`` takes over the tables of a database that is older than this history
(``CREATE TABLE IF NOT EXISTS``). There the keys carry the names their first tool gave
them, and six indexes exist that ``0001`` never made. A later migration that uses a name
would pass on a new database and fail on such a one.

Here every old name that exists becomes the name ``0001`` gives, and the six indexes are
made where they are missing. On a new database the renames find nothing. No row changes;
the tables hold the catalogue, a few hundred rows. The downgrade changes nothing: both
sets of names serve ``0009``.
"""

import sqlalchemy as sa

from alembic import op

revision = "janitorial_0010"
down_revision = "janitorial_0009"
branch_labels = None
depends_on = None

#: table, the name in an older database, the name in this history
RENAMED = (
    ("activities", "activities_slug_unique", "activities_slug_key"),
    ("buildings", "buildings_code_unique", "buildings_code_key"),
    ("task_bundles", "task_bundles_slug_unique", "task_bundles_slug_key"),
    (
        "area_bundle_refs",
        "area_bundle_refs_area_id_areas_id_fk",
        "area_bundle_refs_area_id_fkey",
    ),
    (
        "area_bundle_refs",
        "area_bundle_refs_bundle_id_task_bundles_id_fk",
        "area_bundle_refs_bundle_id_fkey",
    ),
    (
        "area_tasks",
        "area_tasks_activity_id_activities_id_fk",
        "area_tasks_activity_id_fkey",
    ),
    ("area_tasks", "area_tasks_area_id_areas_id_fk", "area_tasks_area_id_fkey"),
    ("areas", "areas_building_id_buildings_id_fk", "areas_building_id_fkey"),
    ("areas", "areas_section_id_sections_id_fk", "areas_section_id_fkey"),
    ("sections", "sections_building_id_buildings_id_fk", "sections_building_id_fkey"),
    (
        "task_bundle_items",
        "task_bundle_items_activity_id_activities_id_fk",
        "task_bundle_items_activity_id_fkey",
    ),
    (
        "task_bundle_items",
        "task_bundle_items_bundle_id_task_bundles_id_fk",
        "task_bundle_items_bundle_id_fkey",
    ),
)

#: The indexes an older database already has: name, table, column
INDEXES = (
    ("idx_area_tasks_activity", "area_tasks", "activity_id"),
    ("idx_area_tasks_area", "area_tasks", "area_id"),
    ("idx_areas_building", "areas", "building_id"),
    ("idx_areas_section", "areas", "section_id"),
    ("idx_sections_building", "sections", "building_id"),
    ("idx_task_bundle_items_bundle", "task_bundle_items", "bundle_id"),
)


def upgrade() -> None:
    # A rename waits for running readers and holds up new ones meanwhile: give up instead.
    op.execute("SET LOCAL lock_timeout = '5s'")
    present = set(
        op.get_bind().scalars(
            sa.text(
                "SELECT conname FROM pg_constraint "
                "WHERE connamespace = 'public'::regnamespace"
            )
        )
    )
    for table, old, new in RENAMED:
        if old in present:
            op.execute(
                # migration-safety: no code of ours uses either name, no row is read
                f"ALTER TABLE public.{table} RENAME CONSTRAINT {old} TO {new}"
            )
    # One was an index and no constraint. It becomes one, under the name of ``0001``.
    if op.get_bind().scalar(
        sa.text("SELECT to_regclass('public.uq_area_bundle_refs')")
    ):
        op.execute(
            "ALTER TABLE public.area_bundle_refs "
            "ADD CONSTRAINT area_bundle_refs_area_id_bundle_id_key "
            "UNIQUE USING INDEX uq_area_bundle_refs"
        )
    for name, table, column in INDEXES:
        op.execute(
            # migration-safety: a catalogue of a few hundred rows, seldom written
            f"CREATE INDEX IF NOT EXISTS {name} ON public.{table} ({column})"
        )


def downgrade() -> None:
    """Nothing: ``0009`` works with either set of names."""
