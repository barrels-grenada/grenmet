"""Rehearse aviationmetdroptwoperson20270101: the two_person checks go and come back.

The service enforces the second-person rule from the organisation setting (#4115), so
the database no longer refuses ``issued_by = checked_by``. The downgrade puts the
checks back NOT VALID, so rows written while the setting was off do not block it.
"""

import importlib.util
import os
from pathlib import Path
from types import ModuleType

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import Connection, text

from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database

FILE = (
    Path(__file__).parent.parent
    / "alembic"
    / "versions"
    / "2027-01-05_aviationmet_drop_two_person.py"
)
NAMES = ("warning_two_person_check", "taf_two_person_check")


def _module() -> ModuleType:
    spec = importlib.util.spec_from_file_location("aviationmet_drop_two_person", FILE)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _present(connection: Connection) -> dict[str, bool]:
    """Constraint name -> validated, for the two checks that exist."""
    rows = connection.execute(
        text(
            "SELECT conname, convalidated FROM pg_constraint "
            "WHERE conname = ANY(:names) "
            "AND connamespace = 'aviationmet'::regnamespace"
        ),
        {"names": list(NAMES)},
    )
    return {row[0]: row[1] for row in rows}


def _run(connection: Connection, step: str) -> None:
    context = MigrationContext.configure(connection)
    with Operations.context(context):
        getattr(_module(), step)()


def test_the_checks_are_gone_and_the_downgrade_restores_them_not_valid() -> None:
    require_owned_database(settings.POSTGRES_DB, os.environ)
    with engine.connect() as connection:
        transaction = connection.begin()
        try:
            # The model has no two_person check, so a fresh database has neither.
            assert _present(connection) == {}

            _run(connection, "downgrade")
            assert _present(connection) == dict.fromkeys(NAMES, False)

            _run(connection, "upgrade")
            assert _present(connection) == {}
        finally:
            transaction.rollback()


def test_the_migration_is_a_dated_contract_step_after_the_settings_expand() -> None:
    module = _module()
    assert module.CONTRACT["expand_revision"] == "aviationmetsettings20261225"
    assert module.down_revision == "aviationmetsettings20261225"
