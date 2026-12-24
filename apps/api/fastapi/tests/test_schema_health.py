"""The migrated schema stays healthy (#2196, part 1 of 3).

Runs our own catalog queries (``src/operations/schema_checks.py``) over every database the
suite migrates: the main database and one fresh database each for wxproducts,
wxwatch, eregister, janitorial and transport (each is built by its own
``alembic upgrade head``).

Known exceptions live in ``src/operations/schema_checks_known.txt``, one per line:
``check | database | identifier | reason``. A finding that is not listed fails,
a line without a reason fails, and a line that matches nothing fails, so the
list can only shrink as the schema is fixed.
"""

from collections.abc import Generator
from pathlib import Path
from uuid import uuid4

import psycopg
import pytest
from alembic.config import Config
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Connection, Engine, make_url

from alembic import command
from src.config import settings
from src.operations.schema_checks import (
    CHECKS,
    NON_ALLOWLISTABLE,
    Finding,
    load_known,
    run_check,
)

ROOT = Path(__file__).resolve().parents[1]
SEPARATE_DATABASES = ("wxproducts", "wxwatch", "eregister", "janitorial", "transport")


def _migrate(engine: Engine, domain: str) -> None:
    config = Config(str(ROOT / "src" / domain / "alembic.ini"))
    config.attributes["expected_database"] = engine.url.database
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")


@pytest.fixture(scope="module")
def migrated_databases(
    test_database: None,
) -> Generator[dict[str, Engine]]:
    """Engines for the main test database and one migrated database per domain."""
    assert test_database is None  # builds the main database
    from src.database import engine as main_engine

    base_url = make_url(str(settings.SQLALCHEMY_DATABASE_URI))
    admin_url = base_url.set(database="postgres", drivername="postgresql")
    admin_dsn = admin_url.render_as_string(hide_password=False)
    engines: dict[str, Engine] = {"main": main_engine}
    created: list[str] = []
    try:
        for domain in SEPARATE_DATABASES:
            name = f"schema_health_{domain}_{uuid4().hex[:12]}"
            with psycopg.connect(admin_dsn, autocommit=True) as admin:
                admin.execute(
                    psycopg.sql.SQL("CREATE DATABASE {}").format(
                        psycopg.sql.Identifier(name)
                    )
                )
            created.append(name)
            engines[domain] = create_engine(base_url.set(database=name))
            _migrate(engines[domain], domain)
        yield engines
    finally:
        for domain, engine in engines.items():
            if domain != "main":
                engine.dispose()
        with psycopg.connect(admin_dsn, autocommit=True) as admin:
            for name in created:
                admin.execute(
                    psycopg.sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(
                        psycopg.sql.Identifier(name)
                    )
                )


@pytest.fixture(scope="module")
def findings(migrated_databases: dict[str, Engine]) -> set[Finding]:
    found: set[Finding] = set()
    for database, engine in migrated_databases.items():
        with engine.connect() as connection:
            for check in CHECKS:
                found.update(
                    (check, database, item) for item in run_check(connection, check)
                )
    return found


def _format(items: set[Finding]) -> str:
    return "\n".join(f"{c} | {d} | {i} | <reason>" for c, d, i in sorted(items))


def test_allowlist_is_well_formed() -> None:
    _, problems = load_known()
    assert problems == [], "\n".join(problems)


def test_no_new_schema_problems(findings: set[Finding]) -> None:
    allowed, _ = load_known()
    new = {f for f in findings if f[0] not in NON_ALLOWLISTABLE} - set(allowed)
    assert new == set(), (
        "schema health: fix the migration, or (only with a real reason) add to "
        f"src/operations/schema_checks_known.txt:\n{_format(new)}"
    )


def test_nothing_that_no_reason_can_excuse(findings: set[Finding]) -> None:
    """A SECURITY DEFINER function without SET search_path, a rule that is not applied."""
    bad = {f for f in findings if f[0] in NON_ALLOWLISTABLE}
    assert bad == set(), "no exceptions for these:\n" + "\n".join(
        f"{c} | {d} | {i}" for c, d, i in sorted(bad)
    )


def test_allowlist_has_no_stale_entries(findings: set[Finding]) -> None:
    allowed, _ = load_known()
    stale = set(allowed) - findings
    assert stale == set(), (
        "these allowlist entries match nothing any more; delete the lines:\n"
        + "\n".join(f"{c} | {d} | {i}" for c, d, i in sorted(stale))
    )


def test_allowlist_loader_rejects_missing_reasons(tmp_path: Path) -> None:
    path = tmp_path / "list.txt"
    path.write_text(
        "# comment\n"
        "no_primary_key | main | public.a | has a reason\n"
        "no_primary_key | main | public.b | \n"
        "no_primary_key | main | public.c\n"
        "bogus | main | public.d | x\n"
        "security_definer_function_unpinned | main | public.f() | no\n"
        "no_primary_key | main | public.a | again\n"
    )
    entries, problems = load_known(path)
    assert list(entries) == [("no_primary_key", "main", "public.a")]
    assert len(problems) == 5


# --- Self-tests: every check fires on a deliberately bad object -------------

PROBE = "schema_health_probe"


@pytest.fixture
def probe(migrated_databases: dict[str, Engine]) -> Generator[Connection]:
    """A connection inside a transaction that is always rolled back.

    It uses a scratch domain database, not the app database, so the suite's
    "SQL without db_async" guard (``tests/isolation.py``) has nothing to flag.
    """
    with migrated_databases["wxwatch"].connect() as connection:
        transaction = connection.begin()
        try:
            connection.execute(text(f"CREATE SCHEMA {PROBE}"))
            yield connection
        finally:
            transaction.rollback()


def _probe_findings(connection: Connection, check: str) -> list[str]:
    return [item for item in run_check(connection, check) if PROBE in item]


def test_detects_unindexed_foreign_key(probe: Connection) -> None:
    for statement in (
        f"CREATE TABLE {PROBE}.parent (id int PRIMARY KEY)",
        f"CREATE TABLE {PROBE}.pair (a int, b int, PRIMARY KEY (a, b))",
        f"CREATE TABLE {PROBE}.bare (p int REFERENCES {PROBE}.parent)",
        f"CREATE TABLE {PROBE}.covered (p int REFERENCES {PROBE}.parent)",
        f"CREATE INDEX ON {PROBE}.covered (p)",
        f"CREATE TABLE {PROBE}.leading (p int REFERENCES {PROBE}.parent, x int)",
        f"CREATE INDEX ON {PROBE}.leading (p, x)",
        f"CREATE TABLE {PROBE}.wrong_order (a int, b int, "
        f"FOREIGN KEY (a, b) REFERENCES {PROBE}.pair)",
        f"CREATE INDEX ON {PROBE}.wrong_order (b, a)",
        f"CREATE TABLE {PROBE}.partial (p int REFERENCES {PROBE}.parent)",
        f"CREATE INDEX ON {PROBE}.partial (p) WHERE p > 0",
        # A lookup by the key never asks for NULL.
        f"CREATE TABLE {PROBE}.filled (p int REFERENCES {PROBE}.parent)",
        f"CREATE INDEX ON {PROBE}.filled (p) WHERE p IS NOT NULL",
        f"CREATE TABLE {PROBE}.other_column (p int REFERENCES {PROBE}.parent, x int)",
        f"CREATE INDEX ON {PROBE}.other_column (p) WHERE x IS NOT NULL",
    ):
        probe.execute(text(statement))
    found = _probe_findings(probe, "unindexed_foreign_key")
    assert sorted(found) == sorted(
        [
            f"{PROBE}.bare:bare_p_fkey",
            f"{PROBE}.wrong_order:wrong_order_a_b_fkey",
            f"{PROBE}.partial:partial_p_fkey",
            f"{PROBE}.other_column:other_column_p_fkey",
        ]
    )


def test_detects_table_without_primary_key(probe: Connection) -> None:
    probe.execute(text(f"CREATE TABLE {PROBE}.keyless (a int)"))
    probe.execute(text(f"CREATE TABLE {PROBE}.keyed (a int PRIMARY KEY)"))
    assert _probe_findings(probe, "no_primary_key") == [f"{PROBE}.keyless"]


def test_detects_duplicate_index(probe: Connection) -> None:
    probe.execute(
        text(
            f"""
            CREATE TABLE {PROBE}.t (a int, b text);
            CREATE INDEX t_a_1 ON {PROBE}.t (a);
            CREATE INDEX t_a_2 ON {PROBE}.t (a);
            CREATE INDEX t_b_lower ON {PROBE}.t (lower(b));
            CREATE INDEX t_b_upper ON {PROBE}.t (upper(b));
            CREATE INDEX t_a_partial ON {PROBE}.t (a) WHERE a > 0;
            CREATE TABLE {PROBE}.n (a int);
            CREATE UNIQUE INDEX n_plain ON {PROBE}.n (a);
            CREATE UNIQUE INDEX n_nnd ON {PROBE}.n (a) NULLS NOT DISTINCT;
            CREATE INDEX t_b_ops ON {PROBE}.t (b);
            CREATE INDEX t_b_pattern ON {PROBE}.t (b text_pattern_ops);
            """
        )
    )
    assert _probe_findings(probe, "duplicate_index") == [f"{PROBE}.t:t_a_1,t_a_2"]


def test_detects_function_without_fixed_search_path(probe: Connection) -> None:
    probe.execute(
        text(
            f"""
            CREATE FUNCTION {PROBE}.loose() RETURNS int LANGUAGE sql
                AS 'SELECT 1';
            CREATE FUNCTION {PROBE}.pinned() RETURNS int LANGUAGE sql
                SET search_path = pg_catalog, pg_temp AS 'SELECT 1';
            CREATE FUNCTION {PROBE}.with_public() RETURNS int LANGUAGE sql
                SET search_path = public, pg_temp AS 'SELECT 1';
            CREATE FUNCTION {PROBE}.with_catalog_and_public() RETURNS int
                LANGUAGE sql
                SET search_path = pg_catalog, public, pg_temp AS 'SELECT 1';
            CREATE FUNCTION {PROBE}.no_temp() RETURNS int LANGUAGE sql
                SET search_path = pg_catalog AS 'SELECT 1';
            CREATE FUNCTION {PROBE}.temp_first() RETURNS int LANGUAGE sql
                SET search_path = pg_temp, pg_catalog AS 'SELECT 1';
            """
        )
    )
    assert _probe_findings(probe, "mutable_search_path") == [
        f"{PROBE}.loose()",
        f"{PROBE}.no_temp()",
        f"{PROBE}.temp_first()",
        f"{PROBE}.with_catalog_and_public()",
        f"{PROBE}.with_public()",
    ]


def test_detects_unpinned_security_definer_function(probe: Connection) -> None:
    probe.execute(
        text(
            f"""
            CREATE FUNCTION {PROBE}.risky() RETURNS int LANGUAGE sql
                SECURITY DEFINER AS 'SELECT 1';
            CREATE FUNCTION {PROBE}.safe() RETURNS int LANGUAGE sql
                SECURITY DEFINER SET search_path = pg_catalog AS 'SELECT 1';
            CREATE FUNCTION {PROBE}.invoker() RETURNS int LANGUAGE sql
                AS 'SELECT 1';
            """
        )
    )
    assert _probe_findings(probe, "security_definer_function_unpinned") == [
        f"{PROBE}.risky()"
    ]


def test_detects_extension_in_public(probe: Connection) -> None:
    # The query is parameterised by schema; "public" is what the real check uses.
    name = probe.execute(
        text(
            "SELECT name FROM pg_available_extensions "
            "WHERE name IN ('pg_trgm', 'citext', 'btree_gin', 'unaccent') "
            "AND installed_version IS NULL ORDER BY name LIMIT 1"
        )
    ).scalar()
    if name is None:
        pytest.skip("no spare contrib extension on this server")
    probe.execute(text(f"CREATE EXTENSION {name} SCHEMA {PROBE}"))
    rows = probe.execute(
        text(CHECKS["extension_in_public"]), {"schema": PROBE}
    ).fetchall()
    assert [row[0] for row in rows] == [name]


def test_detects_security_definer_view(probe: Connection) -> None:
    probe.execute(
        text(
            f"""
            CREATE VIEW {PROBE}.definer AS SELECT 1 AS one;
            CREATE VIEW {PROBE}.invoker WITH (security_invoker = true)
                AS SELECT 1 AS one;
            CREATE VIEW {PROBE}.invoker_t WITH (security_invoker = T)
                AS SELECT 1 AS one;
            """
        )
    )
    assert _probe_findings(probe, "security_definer_view") == [f"{PROBE}.definer"]


def test_detects_rules_that_do_not_hold(probe: Connection) -> None:
    probe.execute(
        text(
            f"""
            CREATE TABLE {PROBE}.parent (id int PRIMARY KEY);
            CREATE TABLE {PROBE}.child (p int, q int CHECK (q > 0));
            ALTER TABLE {PROBE}.child ADD CONSTRAINT unseen
                FOREIGN KEY (p) REFERENCES {PROBE}.parent NOT VALID;
            """
        )
    )
    assert _probe_findings(probe, "constraint_not_validated") == [
        f"{PROBE}.child:unseen"
    ]
    probe.execute(text(f"ALTER TABLE {PROBE}.child VALIDATE CONSTRAINT unseen"))
    assert _probe_findings(probe, "constraint_not_validated") == []


def test_a_rule_that_is_not_applied_is_another_finding(probe: Connection) -> None:
    """A line that excuses an unchecked key must not excuse one that checks nothing."""
    if int(probe.execute(text("SHOW server_version_num")).scalar_one()) < 180000:
        pytest.skip("NOT ENFORCED came with PostgreSQL 18")
    probe.execute(
        text(
            f"""
            CREATE TABLE {PROBE}.parent (id int PRIMARY KEY);
            CREATE TABLE {PROBE}.child (p int);
            ALTER TABLE {PROBE}.child ADD CONSTRAINT idle
                FOREIGN KEY (p) REFERENCES {PROBE}.parent NOT ENFORCED;
            """
        )
    )
    assert _probe_findings(probe, "constraint_not_enforced") == [f"{PROBE}.child:idle"]
    assert _probe_findings(probe, "constraint_not_validated") == []


def test_detects_an_index_whose_build_failed(probe: Connection) -> None:
    probe.execute(text(f"CREATE TABLE {PROBE}.t (a int)"))
    probe.execute(text(f"CREATE INDEX t_good ON {PROBE}.t (a)"))
    probe.execute(text(f"CREATE UNIQUE INDEX t_broken ON {PROBE}.t (a)"))
    # What a failed CREATE INDEX CONCURRENTLY leaves; that needs its own transaction.
    probe.execute(
        text(
            "UPDATE pg_index SET indisvalid = false "
            "WHERE indexrelid = CAST(:broken AS regclass)"
        ),
        {"broken": f"{PROBE}.t_broken"},
    )
    assert _probe_findings(probe, "invalid_index") == [f"{PROBE}.t:t_broken"]


def test_detects_an_id_with_no_foreign_key(probe: Connection) -> None:
    probe.execute(
        text(
            f"""
            CREATE TABLE {PROBE}.route (id int PRIMARY KEY);
            CREATE TABLE {PROBE}.buses (id int PRIMARY KEY);
            CREATE TABLE {PROBE}.trip (
                id int PRIMARY KEY,
                route_id int,
                bus_id int REFERENCES {PROBE}.buses,
                device_id int,
                parent_route_id text
            );
            """
        )
    )
    assert _probe_findings(probe, "id_without_foreign_key") == [
        f"{PROBE}.trip.route_id"
    ]
    probe.execute(
        text(
            f"ALTER TABLE {PROBE}.trip ADD FOREIGN KEY (route_id) REFERENCES {PROBE}.route"
        )
    )
    assert _probe_findings(probe, "id_without_foreign_key") == []


def test_detects_a_status_that_takes_any_text(probe: Connection) -> None:
    probe.execute(
        text(
            f"""
            CREATE TYPE {PROBE}.phase AS ENUM ('open', 'closed');
            CREATE TABLE {PROBE}.t (
                status text,
                old_state varchar(20),
                ruled_status text CHECK (ruled_status IN ('open', 'closed')),
                phase_status {PROBE}.phase,
                runway_status varchar(1000),
                statusnote text
            );
            """
        )
    )
    assert _probe_findings(probe, "status_without_rule") == [
        f"{PROBE}.t.old_state",
        f"{PROBE}.t.status",
    ]
