"""janitorial_0010: a database older than this history ends with the same names as a new one."""

from collections.abc import Callable, Generator
from pathlib import Path
from uuid import uuid4

import psycopg
import pytest
from alembic.config import Config
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine, make_url

from alembic import command
from src.config import settings

ROOT = Path(__file__).resolve().parents[2]

#: What the first tool made, as read from the catalogue of such a database.
AS_IT_WAS = """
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
"""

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
        name = f"janitorial_names_{uuid4().hex[:12]}"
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


def _run(engine: Engine, *steps: Callable[[Config], None]) -> Names:
    with engine.begin() as connection:
        config = Config(str(ROOT / "src/janitorial/alembic.ini"))
        config.attributes["expected_database"] = engine.url.database
        config.attributes["connection"] = connection
        for step in steps:
            step(config)
    with engine.connect() as connection:
        return {(row[0], row[1], row[2]) for row in connection.execute(NAMES)}


def _to(revision: str) -> Callable[[Config], None]:
    return lambda config: command.upgrade(config, revision)


def _as_it_was(config: Config) -> None:
    config.attributes["connection"].execute(text(AS_IT_WAS))


def test_an_older_database_ends_with_the_names_of_a_new_one(
    new_database: Callable[[], Engine],
) -> None:
    older, newer = new_database(), new_database()
    before = _run(older, _to("janitorial_0009"), _as_it_was)
    assert before != _run(newer, _to("janitorial_0009"))
    assert _run(older, _to("janitorial_0010")) == _run(newer, _to("janitorial_0010"))


def test_a_new_database_only_gains_the_six_indexes(
    new_database: Callable[[], Engine],
) -> None:
    engine = new_database()
    before = _run(engine, _to("janitorial_0009"))
    after = _run(engine, _to("janitorial_0010"))
    assert before < after
    assert {name for _, name, _ in after - before} == {
        "idx_area_tasks_activity",
        "idx_area_tasks_area",
        "idx_areas_building",
        "idx_areas_section",
        "idx_sections_building",
        "idx_task_bundle_items_bundle",
    }


def test_going_back_and_up_again_works(new_database: Callable[[], Engine]) -> None:
    engine = new_database()
    up = _run(engine, _to("janitorial_0010"))
    assert (
        _run(engine, lambda config: command.downgrade(config, "janitorial_0009")) == up
    )
    assert _run(engine, _to("janitorial_0010")) == up
