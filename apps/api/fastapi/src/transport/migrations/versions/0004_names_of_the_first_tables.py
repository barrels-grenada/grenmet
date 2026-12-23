"""Give the keys of the first five tables one name everywhere (#2196).

``0001`` takes over the tables of a database that is older than this history
(``CREATE TABLE IF NOT EXISTS``). There the keys carry the names their first tool gave
them, and four indexes exist that ``0001`` never made. A later migration that uses a name
would pass on a new database and fail on such a one. ``janitorial_0010`` does the same
for the cleaning database.

Here every old name that exists becomes the name ``0001`` gives, and the four indexes are
made where they are missing. On a new database the renames find nothing. No row changes;
the tables hold the old timetable, a few hundred rows. The downgrade changes nothing: both
sets of names serve ``0003``.
"""

import sqlalchemy as sa

from alembic import op

revision = "transport_0004"
down_revision = "transport_0003"
branch_labels = None
depends_on = None

#: table, the name in an older database, the name in this history
RENAMED = (
    ("routes", "routes_number_unique", "routes_number_key"),
    ("shifts", "shifts_slug_unique", "shifts_slug_key"),
    ("stops", "stops_slug_unique", "stops_slug_key"),
    ("trips", "trips_route_id_routes_id_fk", "trips_route_id_fkey"),
    ("trips", "trips_shift_id_shifts_id_fk", "trips_shift_id_fkey"),
    ("trip_stops", "trip_stops_stop_id_stops_id_fk", "trip_stops_stop_id_fkey"),
    ("trip_stops", "trip_stops_trip_id_trips_id_fk", "trip_stops_trip_id_fkey"),
)

#: The indexes an older database already has: name, table, column
INDEXES = (
    ("idx_trips_route", "trips", "route_id"),
    ("idx_trips_shift", "trips", "shift_id"),
    ("idx_trip_stops_stop", "trip_stops", "stop_id"),
    ("idx_trip_stops_trip", "trip_stops", "trip_id"),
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
        sa.text("SELECT to_regclass('public.uq_trips_route_shift_dir_day')")
    ):
        op.execute(
            "ALTER TABLE public.trips "
            "ADD CONSTRAINT trips_route_id_shift_id_direction_day_type_key "
            "UNIQUE USING INDEX uq_trips_route_shift_dir_day"
        )
    for name, table, column in INDEXES:
        op.execute(
            # migration-safety: the old timetable, a few hundred rows, no longer written
            f"CREATE INDEX IF NOT EXISTS {name} ON public.{table} ({column})"
        )


def downgrade() -> None:
    """Nothing: ``0003`` works with either set of names."""
