"""The Alembic histories prestart migrates and their database revisions."""

import os
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from functools import cached_property
from pathlib import Path

from alembic.script import ScriptDirectory
from sqlalchemy import Connection, column, create_engine, select, table, text
from sqlalchemy.engine import make_url

from src import db_timeouts

_FASTAPI_ROOT = Path(__file__).resolve().parents[2]


@dataclass(frozen=True)
class History:
    """One Alembic history prestart migrates, and how its database is reached."""

    name: str
    script_location: str
    version_table: str
    # The environment variable prestart checks; None for the main database.
    url_env: str | None

    @cached_property
    def directory(self) -> ScriptDirectory:
        return ScriptDirectory(str(_FASTAPI_ROOT / self.script_location))

    def expected_database(self) -> str:
        """The database name that this history's ``env.py`` demands before it migrates."""
        default = self.name
        if self.name != "eregister" and os.environ.get("ENVIRONMENT") == "staging":
            default += "_staging"
        return os.environ.get(f"{self.name.upper()}_DB_NAME", default)

    def heads(self) -> frozenset[str]:
        return frozenset(self.directory.get_heads())

    def known(self) -> frozenset[str]:
        return frozenset(rev.revision for rev in self.directory.walk_revisions())


MAIN = History(
    name="main",
    script_location="alembic",
    version_table="alembic_version",
    url_env=None,
)
OTHERS = (
    History(
        "wxproducts",
        "src/wxproducts/migrations",
        "wxproducts_alembic_version",
        "WXPRODUCTS_DATABASE_URL",
    ),
    History(
        "wxwatch",
        "src/wxwatch/migrations",
        "wxwatch_alembic_version",
        "WXWATCH_DATABASE_URL",
    ),
    History(
        "eregister",
        "src/eregister/migrations",
        "eregister_alembic_version",
        "EREGISTER_DATABASE_URL",
    ),
    History(
        "janitorial",
        "src/janitorial/migrations",
        "janitorial_alembic_version",
        "JANITORIAL_DATABASE_URL",
    ),
    History(
        "transport",
        "src/transport/migrations",
        "transport_alembic_version",
        "TRANSPORT_DATABASE_URL",
    ),
)


def current_revisions(connection: Connection, name: str) -> frozenset[str]:
    """The revisions in ``public.<name>``; empty when the database has no such table."""
    exists = connection.execute(
        text("SELECT to_regclass(:name) IS NOT NULL"),
        {"name": f"public.{name}"},
    ).scalar()
    if not exists:
        return frozenset()
    version = table(name, column("version_num"), schema="public")
    return frozenset(connection.execute(select(version.c.version_num)).scalars())


@contextmanager
def connect(raw_url: str) -> Iterator[Connection]:
    url = make_url(raw_url)
    if url.get_backend_name() == "postgresql":
        url = url.set(drivername="postgresql+psycopg")
    engine = create_engine(url, connect_args=db_timeouts.sync_connect_args("script"))
    try:
        with engine.connect() as connection:
            yield connection
    finally:
        engine.dispose()


def revisions_of(history: History) -> frozenset[str] | None:
    """One other database's revisions; None when it is not configured.

    A skipped migration also skips the name check in the history's ``env.py``, so
    it is made here, before anything else is read.
    """
    raw = os.environ.get(history.url_env or "")
    if not raw:
        return None
    with connect(raw) as connection:
        name = connection.execute(text("SELECT current_database()")).scalar_one()
        expected = history.expected_database()
        if name != expected:
            raise RuntimeError(
                f"{history.url_env} leads to the database {name!r}, not to {expected!r}"
            )
        return current_revisions(connection, history.version_table)


def other_revisions() -> Iterator[tuple[History, frozenset[str]]]:
    for history in OTHERS:
        current = revisions_of(history)
        if current is not None:
            yield history, current
