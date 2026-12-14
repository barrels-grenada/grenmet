"""Exercise fresh installation and non-destructive Drizzle adoption on real DBs."""

import itertools
import json
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

import pytest
from alembic.config import Config
from sqlalchemy import DDL, column, delete, func, select, text, update
from sqlalchemy import table as sql_table
from sqlalchemy.engine import Engine

from alembic import command
from src.wxproducts.models import weather_metadata

ROOT = Path(__file__).resolve().parents[2]
ASSETS = ROOT / "src/wxproducts/migrations"


def migrate(engine: Engine, expected: str | None = None) -> None:
    config = Config(str(ROOT / "src/wxproducts/alembic.ini"))
    config.attributes["expected_database"] = expected or engine.url.database
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")


def install_drizzle(engine: Engine, count: int = 3) -> None:
    history = json.loads((ASSETS / "drizzle-history.json").read_text())
    with engine.begin() as connection:
        connection.exec_driver_sql("CREATE SCHEMA drizzle")
        connection.exec_driver_sql(
            "CREATE TABLE drizzle.__drizzle_migrations (hash text, created_at bigint)"
        )
        for migration in history[:count]:
            for statement in migration["sql"].split("--> statement-breakpoint"):
                if statement.strip():
                    connection.exec_driver_sql(statement.strip())
            connection.execute(
                text(
                    "INSERT INTO drizzle.__drizzle_migrations VALUES (:hash,:created_at)"
                ),
                migration,
            )


def _wxproducts_head() -> str:
    from alembic.script import ScriptDirectory

    script = ScriptDirectory.from_config(
        Config(str(ROOT / "src/wxproducts/alembic.ini"))
    )
    [head] = script.get_heads()
    return head


def test_fresh_repeat_and_metadata_isolation(fresh_weather_engine: Engine) -> None:
    weather_engine = fresh_weather_engine
    migrate(weather_engine)
    migrate(weather_engine)
    with weather_engine.connect() as connection:
        assert (
            connection.execute(
                text("SELECT version_num FROM wxproducts_alembic_version")
            ).scalar_one()
            == _wxproducts_head()
        )
        assert (
            connection.execute(
                text("SELECT count(*) FROM authored_products")
            ).scalar_one()
            == 0
        )
        assert connection.execute(
            text("SELECT to_regclass('morning_products')")
        ).scalar_one()
    assert set(weather_metadata.tables) == {
        "authored_products",
        "authored_product_revisions",
        "aviation_drafts",
        "aviation_draft_revisions",
        "tropical_systems",
        "tropical_system_entries",
        "tropical_system_changes",
    }


@pytest.mark.parametrize("count", [1, 2, 3])
def test_adopts_supported_history_and_preserves_records(
    fresh_weather_engine: Engine, count: int
) -> None:
    weather_engine = fresh_weather_engine
    install_drizzle(weather_engine, count)
    if count == 3:
        with weather_engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO authored_products(id,kind,draft,revision) VALUES (:id,'morning','{}',7)"
                ),
                {"id": uuid4()},
            )
    migrate(weather_engine)
    migrate(weather_engine)
    with weather_engine.connect() as connection:
        assert connection.execute(
            text("SELECT count(*) FROM authored_products")
        ).scalar_one() == (1 if count == 3 else 0)
        assert (
            connection.execute(
                text("SELECT count(*) FROM drizzle.__drizzle_migrations")
            ).scalar_one()
            == count
        )


@pytest.mark.parametrize(
    "alteration", ["history", "schema", "untracked", "wrong-target"]
)
def test_refuses_unverified_database(
    fresh_weather_engine: Engine, alteration: str
) -> None:
    weather_engine = fresh_weather_engine
    if alteration in {"history", "schema"}:
        install_drizzle(weather_engine)
        with weather_engine.begin() as connection:
            if alteration == "history":
                connection.exec_driver_sql(
                    "UPDATE drizzle.__drizzle_migrations SET hash='unexpected'"
                )
            else:
                connection.exec_driver_sql(
                    "ALTER TABLE authored_products ADD COLUMN unexpected text"
                )
    elif alteration == "untracked":
        with weather_engine.begin() as connection:
            connection.exec_driver_sql("CREATE TABLE unrelated(id int)")
    with pytest.raises(RuntimeError):
        migrate(weather_engine, "wxproducts" if alteration == "wrong-target" else None)
    with weather_engine.connect() as connection:
        assert (
            connection.execute(
                text("SELECT to_regclass('wxproducts_alembic_version')")
            ).scalar_one()
            is None
        )


def test_wxproducts_migrations_form_one_chain_with_a_single_head() -> None:
    from alembic.script import ScriptDirectory

    script = ScriptDirectory.from_config(
        Config(str(ROOT / "src/wxproducts/alembic.ini"))
    )
    heads = script.get_heads()
    assert len(heads) == 1, heads
    # Ancestry, not the head's name: a new migration must not break this test.
    revisions = list(script.walk_revisions())
    for newer, older in itertools.pairwise(revisions):
        assert newer.down_revision == older.revision, newer.revision
    assert revisions[-1].down_revision is None
    chain = {rev.revision for rev in revisions}
    assert {f"wxproducts_000{n}" for n in range(1, 6)} <= chain


def test_tropical_system_changes_downgrade_drops_only_its_table(
    fresh_weather_engine: Engine,
) -> None:
    migrate(fresh_weather_engine)
    config = Config(str(ROOT / "src/wxproducts/alembic.ini"))
    config.attributes["expected_database"] = fresh_weather_engine.url.database
    with fresh_weather_engine.begin() as connection:
        config.attributes["connection"] = connection
        command.downgrade(config, "wxproducts_0003")
    with fresh_weather_engine.connect() as connection:
        assert (
            connection.execute(
                text("SELECT to_regclass('tropical_system_changes')")
            ).scalar_one()
            is None
        )
        assert connection.execute(
            text("SELECT to_regclass('tropical_systems')")
        ).scalar_one()


def test_0005_stamps_existing_entries_with_the_current_storm_id(
    fresh_weather_engine: Engine,
) -> None:
    config = Config(str(ROOT / "src/wxproducts/alembic.ini"))
    config.attributes["expected_database"] = fresh_weather_engine.url.database
    with fresh_weather_engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "wxproducts_0004")
        product, system = uuid4(), uuid4()
        connection.execute(
            text(
                "INSERT INTO authored_products (id, kind, draft, revision, published) "
                "VALUES (:p, 'outlook', '{}', 1, '{}')"
            ),
            {"p": product},
        )
        connection.execute(
            text(
                "INSERT INTO authored_product_revisions (product_id, revision, "
                "action, content, actor_id, actor_name, change_summary) "
                "VALUES (:p, 1, 'publish', '{}', 'a', 'A', 'x')"
            ),
            {"p": product},
        )
        connection.execute(
            text(
                "INSERT INTO tropical_systems (id, season, sequence, name, "
                "feature_type, nhc_storm_id, created_by, updated_by) "
                "VALUES (:s, 2026, 1, 'X', 'disturbance', 'al072026', 'a', 'a')"
            ),
            {"s": system},
        )
        connection.execute(
            text(
                "INSERT INTO tropical_system_entries (system_id, product_id, "
                "revision, action, issued_at, name, feature_type) "
                "VALUES (:s, :p, 1, 'publish', now(), 'X', 'disturbance')"
            ),
            {"s": system, "p": product},
        )
        command.upgrade(config, "head")
        assert (
            connection.execute(
                text("SELECT nhc_storm_id FROM tropical_system_entries")
            ).scalar_one()
            == "al072026"
        )


def test_concurrent_migrations_serialize(fresh_weather_engine: Engine) -> None:
    weather_engine = fresh_weather_engine
    environment = {
        **os.environ,
        "WXPRODUCTS_DATABASE_URL": weather_engine.url.render_as_string(
            hide_password=False
        ),
        "WXPRODUCTS_DB_NAME": str(weather_engine.url.database),
    }

    def run() -> int:
        return subprocess.run(
            [
                sys.executable,
                "-m",
                "alembic",
                "-c",
                "src/wxproducts/alembic.ini",
                "upgrade",
                "head",
            ],
            cwd=ROOT,
            env=environment,
            capture_output=True,
            timeout=60,
        ).returncode

    with ThreadPoolExecutor(max_workers=2) as executor:
        assert list(executor.map(lambda _: run(), range(2))) == [0, 0]


def _seed_change(connection) -> None:
    system = uuid4()
    connection.execute(
        text(
            "INSERT INTO tropical_systems (id, season, sequence, name, "
            "feature_type, created_by, updated_by) "
            "VALUES (:s, 2026, 1, 'X', 'disturbance', 'a', 'a')"
        ),
        {"s": system},
    )
    connection.execute(
        text(
            "INSERT INTO tropical_system_changes (system_id, actor_id, before, after) "
            "VALUES (:s, 'a', '{}', '{}')"
        ),
        {"s": system},
    )


def test_tropical_system_changes_refuse_update_delete_and_truncate(
    fresh_weather_engine: Engine,
) -> None:
    """The change trail is append-only in the database, not only by convention."""
    from sqlalchemy.exc import DBAPIError

    migrate(fresh_weather_engine)
    with fresh_weather_engine.begin() as connection:
        _seed_change(connection)
    for statement in (
        "UPDATE tropical_system_changes SET reason = 'edited'",
        "DELETE FROM tropical_system_changes",
        "TRUNCATE tropical_system_changes",
    ):
        with (
            pytest.raises(DBAPIError, match="append-only"),
            fresh_weather_engine.begin() as connection,
        ):
            connection.execute(text(statement))
    with fresh_weather_engine.connect() as connection:
        assert (
            connection.execute(
                text("SELECT count(*) FROM tropical_system_changes")
            ).scalar_one()
            == 1
        )


def test_new_change_rows_need_no_actor_name(fresh_weather_engine: Engine) -> None:
    migrate(fresh_weather_engine)
    with fresh_weather_engine.begin() as connection:
        _seed_change(connection)
        assert (
            connection.execute(
                text("SELECT actor_name FROM tropical_system_changes")
            ).scalar_one()
            is None
        )


def test_0006_downgrade_removes_the_trail_guard(fresh_weather_engine: Engine) -> None:
    migrate(fresh_weather_engine)
    with fresh_weather_engine.begin() as connection:
        # A new-style row with no stored name, written while the guard is on.
        _seed_change(connection)
    config = Config(str(ROOT / "src/wxproducts/alembic.ini"))
    config.attributes["expected_database"] = fresh_weather_engine.url.database
    with fresh_weather_engine.begin() as connection:
        config.attributes["connection"] = connection
        command.downgrade(config, "wxproducts_0005")
    with fresh_weather_engine.begin() as connection:
        assert (
            connection.execute(
                text(
                    "SELECT count(*) FROM pg_trigger WHERE tgname LIKE "
                    "'tropical_system_changes_append_only%'"
                )
            ).scalar_one()
            == 0
        )
        # The name was filled from the user id, and the row can be edited again.
        assert (
            connection.execute(
                text("SELECT actor_name FROM tropical_system_changes")
            ).scalar_one()
            == "a"
        )
        updated = connection.execute(
            text("UPDATE tropical_system_changes SET reason = 'ok'")
        )
        assert updated.rowcount == 1


@pytest.mark.parametrize(
    "table", ["authored_product_revisions", "aviation_draft_revisions"]
)
def test_revision_trails_refuse_update_delete_and_truncate(
    fresh_weather_engine: Engine, table: str
) -> None:
    """The weather revision trails are append-only in the database (#2906)."""
    from sqlalchemy.exc import DBAPIError

    migrate(fresh_weather_engine)
    product, draft = uuid4(), uuid4()
    with fresh_weather_engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO authored_products(id,kind,draft,revision) "
                "VALUES (:id,'morning','{}',1)"
            ),
            {"id": product},
        )
        connection.execute(
            text(
                "INSERT INTO authored_product_revisions (product_id, revision, "
                "action, content, actor_id, actor_name, change_summary) "
                "VALUES (:id, 1, 'draft', '{}', 'a', 'A', 's')"
            ),
            {"id": product},
        )
        connection.execute(
            text(
                "INSERT INTO aviation_drafts(id,kind,station,content,revision,"
                "actor_id,actor_name,updated_at) "
                "VALUES (:id,'METAR','TGPY','{}',1,'a','A',now())"
            ),
            {"id": draft},
        )
        connection.execute(
            text(
                "INSERT INTO aviation_draft_revisions(draft_id,revision,content,"
                "actor_id,actor_name,recorded_at) "
                "VALUES (:id,1,'{}','a','A',now())"
            ),
            {"id": draft},
        )
    trail = sql_table(table, column("actor_name"))
    for statement in (
        update(trail).values(actor_name="edited"),
        delete(trail),
        DDL("TRUNCATE %(table)s CASCADE", context={"table": table}),
    ):
        with (
            pytest.raises(DBAPIError, match="append-only"),
            fresh_weather_engine.begin() as connection,
        ):
            connection.execute(statement)
    with fresh_weather_engine.connect() as connection:
        assert (
            connection.execute(select(func.count()).select_from(trail)).scalar_one()
            == 1
        )


def test_0007_downgrade_removes_the_revision_guards(
    fresh_weather_engine: Engine,
) -> None:
    migrate(fresh_weather_engine)
    config = Config(str(ROOT / "src/wxproducts/alembic.ini"))
    config.attributes["expected_database"] = fresh_weather_engine.url.database
    with fresh_weather_engine.begin() as connection:
        config.attributes["connection"] = connection
        command.downgrade(config, "wxproducts_0006")
    with fresh_weather_engine.connect() as connection:
        assert (
            connection.execute(
                text(
                    "SELECT count(*) FROM pg_trigger WHERE tgname LIKE "
                    "'authored_product_revisions_append_only%' OR tgname LIKE "
                    "'aviation_draft_revisions_append_only%'"
                )
            ).scalar_one()
            == 0
        )
        assert (
            connection.execute(
                text(
                    "SELECT count(*) FROM pg_proc WHERE proname LIKE "
                    "'%revisions_append_only'"
                )
            ).scalar_one()
            == 0
        )


def test_downgrade_fills_a_missing_actor_name_from_the_user_id(
    fresh_weather_engine: Engine,
) -> None:
    """Rows saved with an id only (NULL name) survive 0008 and 0007 downgrades (#3423)."""
    migrate(fresh_weather_engine)
    product, draft = uuid4(), uuid4()
    with fresh_weather_engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO authored_products(id,kind,draft,revision) "
                "VALUES (:id,'morning','{}',1)"
            ),
            {"id": product},
        )
        connection.execute(
            text(
                "INSERT INTO authored_product_revisions (product_id, revision, "
                "action, content, actor_id, change_summary) "
                "VALUES (:id, 1, 'draft', '{}', 'user-1', 's')"
            ),
            {"id": product},
        )
        connection.execute(
            text(
                "INSERT INTO aviation_drafts(id,kind,station,content,revision,"
                "actor_id,updated_at) VALUES (:id,'METAR','TGPY','{}',1,'user-1',now())"
            ),
            {"id": draft},
        )
        connection.execute(
            text(
                "INSERT INTO aviation_draft_revisions(draft_id,revision,content,"
                "actor_id,recorded_at) VALUES (:id,1,'{}','user-1',now())"
            ),
            {"id": draft},
        )
    config = Config(str(ROOT / "src/wxproducts/alembic.ini"))
    config.attributes["expected_database"] = fresh_weather_engine.url.database
    with fresh_weather_engine.begin() as connection:
        config.attributes["connection"] = connection
        command.downgrade(config, "wxproducts_0006")
    with fresh_weather_engine.connect() as connection:
        for table in (
            sql_table("authored_product_revisions", column("actor_name")),
            sql_table("aviation_drafts", column("actor_name")),
            sql_table("aviation_draft_revisions", column("actor_name")),
        ):
            assert (
                connection.execute(select(table.c.actor_name)).scalar_one() == "user-1"
            )
