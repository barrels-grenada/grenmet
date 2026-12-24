"""The run tables come on top of a bus database that is already in use."""

from alembic.config import Config
from sqlalchemy import Connection, Engine, inspect

from alembic import command
from tests.transport.test_timetable import _config

RUN_TABLES = {
    "runs",
    "run_steps",
    "run_stop_arrivals",
    "check_ins",
    "check_in_undos",
    "rider_stops",
}


def _columns(connection: Connection) -> dict[str, set[str]]:
    look = inspect(connection)
    return {t: {c["name"] for c in look.get_columns(t)} for t in look.get_table_names()}


def _upgrade(config: Config, *steps: str) -> None:
    for step in steps:
        command.upgrade(config, step)


def test_a_database_at_the_revision_before_the_runs_gains_only_their_tables(
    fresh_weather_engine: Engine,
) -> None:
    with fresh_weather_engine.begin() as connection:
        config = _config(connection, fresh_weather_engine.url.database)
        _upgrade(config, "transport_0004")
        before = _columns(connection)
        assert not RUN_TABLES & set(before)
        _upgrade(config, "head")
        after = _columns(connection)
    assert set(after) >= RUN_TABLES
    assert {table: after[table] for table in before} == before
