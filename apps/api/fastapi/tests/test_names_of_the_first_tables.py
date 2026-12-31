"""A database older than our migrations ends with the same names as a new one (#2196).

The cleaning and the bus database began with another tool; ``0001`` of each history took
its tables over. ``janitorial_0010`` and ``transport_0004`` give the keys one name."""

from collections.abc import Callable, Generator
from pathlib import Path
from typing import NamedTuple
from uuid import uuid4

import psycopg
import pytest
from alembic.config import Config
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine, make_url

from alembic import command
from src.config import settings

ROOT = Path(__file__).resolve().parents[1]


class Taken(NamedTuple):
    """A database that ``0001`` took over, and the step that gives the names."""

    domain: str
    before: str
    after: str
    #: What the first tool made, as read from the catalogue of such a database.
    as_it_was: str
    indexes: frozenset[str]


CLEANING = Taken(
    "janitorial",
    "janitorial_0009",
    "janitorial_0010",
    """
ALTER TABLE activities RENAME CONSTRAINT activities_slug_key TO activities_slug_unique;
ALTER TABLE buildings RENAME CONSTRAINT buildings_code_key TO buildings_code_unique;
ALTER TABLE task_bundles RENAME CONSTRAINT task_bundles_slug_key TO task_bundles_slug_unique;
ALTER TABLE area_bundle_refs RENAME CONSTRAINT area_bundle_refs_area_id_fkey
  TO area_bundle_refs_area_id_areas_id_fk;
ALTER TABLE area_bundle_refs RENAME CONSTRAINT area_bundle_refs_bundle_id_fkey
  TO area_bundle_refs_bundle_id_task_bundles_id_fk;
ALTER TABLE area_bundle_refs DROP CONSTRAINT area_bundle_refs_area_id_bundle_id_key;
CREATE UNIQUE INDEX uq_area_bundle_refs ON area_bundle_refs (area_id, bundle_id);
ALTER TABLE area_tasks RENAME CONSTRAINT area_tasks_activity_id_fkey
  TO area_tasks_activity_id_activities_id_fk;
ALTER TABLE area_tasks RENAME CONSTRAINT area_tasks_area_id_fkey
  TO area_tasks_area_id_areas_id_fk;
ALTER TABLE areas RENAME CONSTRAINT areas_building_id_fkey
  TO areas_building_id_buildings_id_fk;
ALTER TABLE areas RENAME CONSTRAINT areas_section_id_fkey
  TO areas_section_id_sections_id_fk;
ALTER TABLE sections RENAME CONSTRAINT sections_building_id_fkey
  TO sections_building_id_buildings_id_fk;
ALTER TABLE task_bundle_items RENAME CONSTRAINT task_bundle_items_activity_id_fkey
  TO task_bundle_items_activity_id_activities_id_fk;
ALTER TABLE task_bundle_items RENAME CONSTRAINT task_bundle_items_bundle_id_fkey
  TO task_bundle_items_bundle_id_task_bundles_id_fk;
CREATE INDEX idx_area_tasks_activity ON area_tasks (activity_id);
CREATE INDEX idx_area_tasks_area ON area_tasks (area_id);
CREATE INDEX idx_areas_building ON areas (building_id);
CREATE INDEX idx_areas_section ON areas (section_id);
CREATE INDEX idx_sections_building ON sections (building_id);
CREATE INDEX idx_task_bundle_items_bundle ON task_bundle_items (bundle_id);
""",
    frozenset(
        {
            "idx_area_tasks_activity",
            "idx_area_tasks_area",
            "idx_areas_building",
            "idx_areas_section",
            "idx_sections_building",
            "idx_task_bundle_items_bundle",
        }
    ),
)
BUS = Taken(
    "transport",
    "transport_0003",
    "transport_0004",
    """
ALTER TABLE routes RENAME CONSTRAINT routes_number_key TO routes_number_unique;
ALTER TABLE shifts RENAME CONSTRAINT shifts_slug_key TO shifts_slug_unique;
ALTER TABLE stops RENAME CONSTRAINT stops_slug_key TO stops_slug_unique;
ALTER TABLE trips RENAME CONSTRAINT trips_route_id_fkey TO trips_route_id_routes_id_fk;
ALTER TABLE trips RENAME CONSTRAINT trips_shift_id_fkey TO trips_shift_id_shifts_id_fk;
ALTER TABLE trips DROP CONSTRAINT trips_route_id_shift_id_direction_day_type_key;
CREATE UNIQUE INDEX uq_trips_route_shift_dir_day
  ON trips (route_id, shift_id, direction, day_type);
ALTER TABLE trip_stops RENAME CONSTRAINT trip_stops_stop_id_fkey
  TO trip_stops_stop_id_stops_id_fk;
ALTER TABLE trip_stops RENAME CONSTRAINT trip_stops_trip_id_fkey
  TO trip_stops_trip_id_trips_id_fk;
CREATE INDEX idx_trips_route ON trips (route_id);
CREATE INDEX idx_trips_shift ON trips (shift_id);
CREATE INDEX idx_trip_stops_stop ON trip_stops (stop_id);
CREATE INDEX idx_trip_stops_trip ON trip_stops (trip_id);
""",
    frozenset(
        {
            "idx_trips_route",
            "idx_trips_shift",
            "idx_trip_stops_stop",
            "idx_trip_stops_trip",
        }
    ),
)
both = pytest.mark.parametrize("taken", [CLEANING, BUS], ids=lambda t: t.domain)

NAMES = text("""
    SELECT conrelid::regclass::text, conname, pg_get_constraintdef(oid)
    FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype <> 'n'
    UNION ALL
    SELECT i.indrelid::regclass::text, c.relname, pg_get_indexdef(i.indexrelid)
    FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relnamespace = 'public'::regnamespace
""")

Names = set[tuple[str, str, str]]


@pytest.fixture
def new_database(test_database: None) -> Generator[Callable[[], Engine]]:
    assert test_database is None  # the server is there
    base = make_url(str(settings.SQLALCHEMY_DATABASE_URI))
    admin = base.set(database="postgres", drivername="postgresql").render_as_string(
        hide_password=False
    )
    made: list[Engine] = []

    def make() -> Engine:
        name = f"first_names_{uuid4().hex[:12]}"
        with psycopg.connect(admin, autocommit=True) as server:
            server.execute(
                psycopg.sql.SQL("CREATE DATABASE {}").format(
                    psycopg.sql.Identifier(name)
                )
            )
        made.append(create_engine(base.set(database=name)))
        return made[-1]

    try:
        yield make
    finally:
        with psycopg.connect(admin, autocommit=True) as server:
            for engine in made:
                engine.dispose()
                server.execute(
                    psycopg.sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(
                        psycopg.sql.Identifier(str(engine.url.database))
                    )
                )


def _run(engine: Engine, taken: Taken, *steps: Callable[[Config], None]) -> Names:
    with engine.begin() as connection:
        config = Config(str(ROOT / "src" / taken.domain / "alembic.ini"))
        config.attributes["expected_database"] = engine.url.database
        config.attributes["connection"] = connection
        for step in steps:
            step(config)
    with engine.connect() as connection:
        return {(row[0], row[1], row[2]) for row in connection.execute(NAMES)}


def _to(revision: str) -> Callable[[Config], None]:
    return lambda config: command.upgrade(config, revision)


def _as_it_was(taken: Taken) -> Callable[[Config], None]:
    return lambda config: config.attributes["connection"].execute(text(taken.as_it_was))


def _partly_as_it_was(taken: Taken) -> Callable[[Config], None]:
    """Every second key has its old name, and the old indexes are gone."""
    old = [line for line in taken.as_it_was.split(";") if "RENAME" in line][::2]
    return lambda config: config.attributes["connection"].execute(text(";".join(old)))


@pytest.mark.parametrize("state", [_as_it_was, _partly_as_it_was])
@both
def test_an_older_database_ends_with_the_names_of_a_new_one(
    new_database: Callable[[], Engine],
    taken: Taken,
    state: Callable[[Taken], Callable[[Config], None]],
) -> None:
    older, newer = new_database(), new_database()
    before = _run(older, taken, _to(taken.before), state(taken))
    assert before != _run(newer, taken, _to(taken.before))
    assert _run(older, taken, _to(taken.after)) == _run(newer, taken, _to(taken.after))


@both
def test_a_new_database_only_gains_the_indexes(
    new_database: Callable[[], Engine], taken: Taken
) -> None:
    engine = new_database()
    before = _run(engine, taken, _to(taken.before))
    after = _run(engine, taken, _to(taken.after))
    assert before < after
    assert {name for _, name, _ in after - before} == taken.indexes


@both
def test_going_back_and_up_again_works(
    new_database: Callable[[], Engine], taken: Taken
) -> None:
    engine = new_database()
    up = _run(engine, taken, _to(taken.after))

    def back(config: Config) -> None:
        command.downgrade(config, taken.before)

    assert _run(engine, taken, back) == up
    assert _run(engine, taken, _to(taken.after)) == up
