"""The database check-up names what matters, reads only, and shows no stored value (#2196).

It runs over one small database of its own, built here with one of each problem, so the
app database and what other tests leave in it play no part.
"""

import json
import socket
import time
from collections.abc import Generator
from uuid import uuid4

import psycopg
import pytest
from sqlalchemy import text
from sqlalchemy.engine import Connection, make_url
from sqlalchemy.exc import DBAPIError

from src.config import settings
from src.operations import database_report as report
from src.operations import rollback_preflight, schema_checks

SECRET = "value-of-a-person"

#: Where this database keeps the state of its migrations.
STATE = "shop_version"

TABLES = """
CREATE TABLE shop_version (version_num text PRIMARY KEY);
CREATE SCHEMA shop;
CREATE TABLE shop.person (id int PRIMARY KEY, name text);
CREATE TABLE shop.sale (
    id int PRIMARY KEY,
    person_id int NOT NULL REFERENCES shop.person,
    note text,
    status text
);
CREATE TABLE shop.refund (id int PRIMARY KEY, sale_id int REFERENCES shop.sale);
CREATE TABLE shop.parcel (id int PRIMARY KEY, sale_id int);
INSERT INTO shop.person SELECT n, '__VALUE__' FROM generate_series(1, 20) AS n;
INSERT INTO shop.sale SELECT n, 1 + n % 20, '__VALUE__', '__VALUE__'
    FROM generate_series(1, 1200) AS n;
INSERT INTO shop.refund SELECT n, n FROM generate_series(1, 10) AS n;
ALTER TABLE shop.parcel ADD CONSTRAINT parcel_note CHECK (id > 0) NOT VALID;
CREATE INDEX sale_note ON shop.sale (note);
CREATE UNIQUE INDEX sale_unique ON shop.sale (id, status);
CREATE INDEX refund_sale ON shop.refund (sale_id);
CREATE INDEX refund_sale_again ON shop.refund (sale_id);
CREATE INDEX refund_id ON shop.refund ((id + 1));
ALTER TABLE shop.sale ADD CONSTRAINT sale_note_when_open
    CHECK (status <> 'open' OR note IS NOT NULL);
CREATE TABLE shop.shelf (row_number int, place int, PRIMARY KEY (row_number, place));
CREATE TABLE shop.item (
    id int PRIMARY KEY,
    row_number int,
    place int,
    FOREIGN KEY (row_number, place) REFERENCES shop.shelf
);
CREATE INDEX item_place ON shop.item (place);
""".replace("__VALUE__", SECRET)


@pytest.fixture(scope="module")
def shop(test_database: None) -> Generator[str]:
    """The address of a database with the tables above, counted and read a few times."""
    assert test_database is None  # the server is there
    base = make_url(str(settings.SQLALCHEMY_DATABASE_URI)).set(drivername="postgresql")
    name = f"database_report_{uuid4().hex[:12]}"
    admin = base.set(database="postgres").render_as_string(hide_password=False)
    address = base.set(database=name).render_as_string(hide_password=False)
    with psycopg.connect(admin, autocommit=True) as server:
        server.execute(
            psycopg.sql.SQL("CREATE DATABASE {}").format(psycopg.sql.Identifier(name))
        )
    try:
        with psycopg.connect(address, autocommit=True) as connection:
            for statement in filter(str.strip, TABLES.split(";")):
                connection.execute(psycopg.sql.SQL(statement))
            for _ in range(3):
                connection.execute("SELECT count(note) FROM shop.sale").fetchall()
            connection.execute("SELECT pg_stat_force_next_flush()")
            connection.execute("ANALYZE")
        yield address
    finally:
        with psycopg.connect(admin, autocommit=True) as server:
            server.execute(
                psycopg.sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(
                    psycopg.sql.Identifier(name)
                )
            )


def _parts(address: str, **options: int) -> dict[str, report.Part]:
    with report.read_only(address) as connection:
        database = report.examine(connection, "shop", **options)
    return {part.title: part for part in database.parts}


def _named(parts: dict[str, report.Part], start: str) -> report.Part:
    return next(part for title, part in parts.items() if title.startswith(start))


def test_a_key_without_an_index_counts_where_the_table_has_some_size(shop: str) -> None:
    part = _named(_parts(shop), "Foreign keys without an index")
    assert part.rows == [
        {
            "name": "shop.sale:sale_person_id_fkey",
            "rows": 1200,
            "refers_to": "shop.person",
            "rows_deleted_there": 0,
        }
    ]
    # The key of two columns on the empty table of items is only counted.
    assert part.more == 1
    smaller = _named(_parts(shop, min_rows=5000), "Foreign keys without an index")
    assert (smaller.rows, smaller.more) == ([], 2)


def test_rules_that_do_not_hold_are_named_with_their_check(shop: str) -> None:
    """The status has a rule that ties it to the note. That one says nothing about its words."""
    found = {
        (row["check"], row["name"], row["means"])
        for row in _named(_parts(shop), "Rules the database").rows
    }
    assert found == {
        (
            "constraint_not_validated",
            "shop.parcel:parcel_note",
            "new rows are checked, the old ones never were",
        ),
        ("id_without_foreign_key", "shop.parcel.sale_id", "an id may lead nowhere"),
        ("status_without_rule", "shop.sale.status", "any text is taken"),
    }


def test_a_rule_we_left_out_on_purpose_is_only_counted(
    shop: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    reasons = {
        ("status_without_rule", "shop", "shop.sale.status"): "the provider's own word",
        (
            "id_without_foreign_key",
            "shop",
            "shop.parcel.sale_id",
        ): "to be added in a follow-up migration (#1)",
    }
    monkeypatch.setattr(schema_checks, "load_known", lambda: (reasons, []))
    part = _named(_parts(shop), "Rules the database")
    assert [(row["name"], row["reason"]) for row in part.rows] == [
        ("shop.parcel:parcel_note", None),
        ("shop.parcel.sale_id", "to be added in a follow-up migration (#1)"),
    ]
    assert (part.more, part.more_are) == (1, "meant to be so")


def test_what_the_database_image_brings_is_no_difference(
    shop: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    found = {"extension_in_public": ["citext", "postgis"]}
    monkeypatch.setattr(
        schema_checks, "run_check", lambda _, check: found.get(check, [])
    )
    part = _named(_parts(shop), "Different")
    assert part.rows == [{"name": "citext", "check": "extension_in_public"}]


def test_what_our_migrations_do_not_build_is_listed_first(shop: str) -> None:
    parts = _parts(shop)
    assert next(iter(parts)).startswith("Different from what our migrations build")
    names = {row["name"] for row in _named(parts, "Different").rows}
    assert "shop.sale:sale_person_id_fkey" in names


def test_only_an_index_that_serves_nothing_is_called_unused(shop: str) -> None:
    """Not the one that guards a rule, and not one that begins with a column of a foreign
    key: a delete in the other table can use that one, also when the key has a second."""
    parts = _parts(shop)
    part = _named(parts, "Indexes nobody has read")
    assert [(row["name"], row["on_table"]) for row in part.rows] == [
        ("shop.sale_note", "shop.sale")
    ]
    # The one on the table of ten rows is only counted: no reader needs it there.
    assert (part.more, part.more_are) == (1, "on smaller tables")
    twice = _named(parts, "Two indexes for the same columns")
    assert twice.rows == [{"name": "shop.refund:refund_sale,refund_sale_again"}]


def test_large_tables_and_searches_without_an_index_are_measured(shop: str) -> None:
    # A table without a row is never among the largest.
    every = [row["name"] for row in _named(_parts(shop), "Largest tables").rows]
    assert sorted(every) == ["shop.person", "shop.refund", "shop.sale"]
    parts = _parts(shop, limit=1)
    (largest,) = _named(parts, "Largest tables").rows
    assert (largest["name"], largest["rows"]) == ("shop.sale", 1200)
    assert largest["bytes"] > largest["index_bytes"] > 0
    (read,) = _named(parts, "Tables of 1,000 rows").rows
    assert read["name"] == "shop.sale"
    assert read["searches_without_an_index"] >= 3
    assert read["rows_read_by_them"] >= 3 * 1200


def test_it_says_that_slow_statements_are_not_counted(shop: str) -> None:
    part = _named(_parts(shop), "Statements that took the most time")
    assert part.rows == []
    assert part.advice.startswith("Not counted here")


def test_statements_that_cannot_be_read_do_not_cost_the_rest(
    shop: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The extension can be installed and still not be loaded by the server."""

    def refused(connection: Connection, *_: object) -> report.Part:
        connection.execute(text("SELECT 1 FROM pg_stat_statements"))
        raise AssertionError("it was read")

    monkeypatch.setattr(report, "_counted_statements", refused)
    parts = _parts(shop)
    part = _named(parts, "Statements that took the most time")
    assert (part.rows, part.advice) == ([], "Not counted here: ProgrammingError.")
    assert _named(parts, "Foreign keys without an index").rows


def test_nothing_can_be_changed_through_it(shop: str) -> None:
    with (
        report.read_only(shop) as connection,
        pytest.raises(DBAPIError, match="read-only transaction"),
    ):
        connection.execute(text("DELETE FROM shop.refund"))


@pytest.mark.parametrize("arguments", [[], ["--json"]])
def test_the_command_shows_no_value_and_no_address(
    shop: str,
    arguments: list[str],
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    gone = make_url(shop).set(
        host="127.0.0.1", port=1, username="someone", password="hidden-word"
    )
    monkeypatch.setattr(
        report,
        "configured",
        lambda: [
            ("gone", STATE, gone.render_as_string(hide_password=False)),
            ("shop", STATE, shop),
        ],
    )
    assert report.main(arguments) == 1
    printed = capsys.readouterr()
    # The one that cannot be read does not stop the others.
    assert "shop.sale:sale_person_id_fkey" in printed.out
    assert "gone" in printed.out
    for hidden in (SECRET, "someone", "hidden-word", "127.0.0.1", str(gone.database)):
        assert hidden not in printed.out + printed.err
    if arguments:
        answer = json.loads(printed.out)
        assert [database["name"] for database in answer["databases"]] == ["shop"]
        assert answer["not_read"] == {"gone": "OperationalError"}


@pytest.mark.parametrize(
    "address",
    ["postgresql://app:hidden-word@127.0.0.1:port/main", "sqlite:///hidden-word"],
)
def test_an_address_that_is_wrong_does_not_stop_the_others(
    shop: str,
    address: str,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setattr(
        report,
        "configured",
        lambda: [
            ("wrong", STATE, address),
            ("strange", "another_version", shop),
            ("shop", STATE, shop),
            ("bus", STATE, ""),
        ],
    )
    assert report.main([]) == 1
    printed = capsys.readouterr().out
    assert "wrong: could not be read (" in printed
    # Nothing would be found in an empty database, or in one of somebody else.
    assert "strange: could not be read (our migrations never ran there)" in printed
    assert "shop.sale:sale_person_id_fkey" in printed
    assert "hidden-word" not in printed
    assert "Not looked at, no address in the environment: bus" in printed


def test_a_server_that_never_answers_does_not_hold_up_the_others(
    shop: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(report, "CONNECT_SECONDS", 2)
    with socket.create_server(("127.0.0.1", 0)) as silent:
        address = f"postgresql://app:word@127.0.0.1:{silent.getsockname()[1]}/main"
        monkeypatch.setattr(
            report,
            "configured",
            lambda: [("silent", STATE, address), ("shop", STATE, shop)],
        )
        assert report.main([]) == 1
    printed = capsys.readouterr().out
    assert "silent: could not be read (OperationalError)" in printed
    assert "shop.sale:sale_person_id_fkey" in printed


def test_a_finding_is_not_a_failure(
    shop: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(report, "configured", lambda: [("shop", STATE, shop)])
    assert report.main(["--min-rows", "5000"]) == 0
    printed = capsys.readouterr().out
    assert "could not be read" not in printed
    assert "2 more on smaller tables" in printed
    # This database was made a moment ago: nobody ever set its counters back.
    assert "use counted since a day the server does not know" in printed


def test_every_database_is_named_also_one_without_an_address(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for history in rollback_preflight.OTHERS:
        monkeypatch.delenv(str(history.url_env), raising=False)
    monkeypatch.setenv("WXWATCH_DATABASE_URL", "postgresql://a@example.invalid/wxwatch")
    known = report.configured()
    assert [(name, state) for name, state, address in known if address] == [
        ("main", rollback_preflight.MAIN.version_table),
        ("wxwatch", "wxwatch_alembic_version"),
    ]
    assert [name for name, _, address in known if not address] == [
        "wxproducts",
        "eregister",
        "janitorial",
        "transport",
    ]


TABLES_WE_HAVE = frozenset({"public.user", "public.session", "hr.leave_request"})


@pytest.mark.parametrize(
    ("query", "subject"),
    [
        (
            'SELECT s.id FROM session AS s JOIN public."user" u ON u.id = s.user_id',
            "SELECT on public.session, public.user",
        ),
        ("UPDATE hr.leave_request SET reason = $1", "UPDATE on hr.leave_request"),
        ("-- why\nDELETE FROM ONLY session WHERE id = $1", "DELETE on public.session"),
        ("INSERT INTO other.place VALUES ($1)", "INSERT on no table of ours"),
        # Whatever else stands in it: a nested comment, an alias, a constant, a password.
        (
            "SELECT /* outer /* inner */ asha@example.com */ 'me' AS \"Asha\" FROM session",
            "SELECT on public.session",
        ),
        ('SELECT 1 FROM "asha@example.com"', "SELECT on no table of ours"),
        ("SELECT 1 FROM asha", "SELECT on no table of ours"),
        ("ALTER ROLE app PASSWORD 'word'", "Other statement on no table of ours"),
        ("", "Other statement on no table of ours"),
    ],
)
def test_a_statement_is_told_in_our_words_only(query: str, subject: str) -> None:
    assert report.statement_subject(query, TABLES_WE_HAVE) == subject


def test_a_text_full_of_comments_is_read_in_one_pass() -> None:
    """Trying every way to cut the comments would take longer than anybody lives."""
    started = time.monotonic()
    subject = report.statement_subject("/*" + "*//*" * 50_000, TABLES_WE_HAVE)
    assert subject == "Other statement on no table of ours"
    assert time.monotonic() - started < 5
