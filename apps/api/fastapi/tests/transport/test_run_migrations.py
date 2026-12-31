"""The run tables come on top of a bus database that is already in use."""

from alembic.config import Config
from sqlalchemy import Connection, Engine, inspect, text

from alembic import command
from tests.transport.test_runs import SEED
from tests.transport.test_timetable import _config

RUN_TABLES = {
    "runs",
    "run_steps",
    "run_stop_arrivals",
    "check_ins",
    "check_in_undos",
    "rider_stops",
}


#: A run that was driven: two stops, a start, an end and one rider.
DRIVEN = """
INSERT INTO runs (id, trip_id, service_date, status, driver_user_id, assigned_by,
  assigned_at, started_at, ended_at) VALUES
  (7, 1, '2026-03-10', 'ended', gen_random_uuid(), gen_random_uuid(),
   '2026-03-09T12:00Z', '2026-03-10T15:00Z', '2026-03-10T15:40Z'),
  (8, 4, '2026-03-10', 'scheduled', NULL, NULL, NULL, NULL, NULL);
INSERT INTO run_steps (run_id, actor_user_id, idempotency_key, step, stop_sequence,
  device_time, received_at, applied)
  SELECT 7, driver_user_id, key, step::run_step_kind, stop, started_at, started_at, true
  FROM runs, (VALUES ('a', 'start', NULL), ('b', 'stop', 1), ('c', 'stop', 2),
    ('d', 'end', NULL)) AS made (key, step, stop) WHERE id = 7;
INSERT INTO run_stop_arrivals (run_id, stop_sequence, stop_id, reached_at) VALUES
  (7, 1, 1, '2026-03-10T15:01Z'), (7, 2, 2, '2026-03-10T15:20Z');
INSERT INTO check_ins (run_id, rider_user_id, stop_id, checked_in_at) VALUES
  (7, gen_random_uuid(), 1, '2026-03-10T14:59Z');
"""
FIRST_RUN_TABLES = ("runs", "run_steps", "run_stop_arrivals", "check_ins")


def _rows(connection: Connection, table: str) -> list[dict[str, object]]:
    found = connection.execute(text(f"SELECT * FROM {table} ORDER BY 1, 2"))  # noqa: S608
    return [dict(row) for row in found.mappings()]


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


def test_a_database_that_already_holds_runs_keeps_every_row(
    fresh_weather_engine: Engine,
) -> None:
    with fresh_weather_engine.begin() as connection:
        config = _config(connection, fresh_weather_engine.url.database)
        _upgrade(config, "transport_0005")
        connection.exec_driver_sql(SEED + DRIVEN)
        before = {table: _rows(connection, table) for table in FIRST_RUN_TABLES}
        assert [len(rows) for rows in before.values()] == [2, 4, 2, 1]
        _upgrade(config, "head")
        after = {table: _rows(connection, table) for table in FIRST_RUN_TABLES}
    for table, rows in before.items():
        assert len(after[table]) == len(rows)
        for old, new in zip(rows, after[table], strict=True):
            # What came later is empty: no cancellation, and nobody was removed.
            assert new == old | dict.fromkeys(new.keys() - old.keys())
    for table in ("run_steps", "check_ins"):
        for row in after[table]:
            assert "person_removed_at" in row, table
            assert row["person_removed_at"] is None, table
