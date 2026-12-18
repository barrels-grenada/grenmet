"""Emails are stored lower-case and unique ignoring case (#4008)."""

import importlib.util
import pathlib

import pytest
from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import user_queries
from src.auth.models import User
from tests.factories import make_user

VERSIONS = pathlib.Path("alembic/versions")


def _migration():
    path = next(VERSIONS.glob("*lower_email_unique.py"))
    spec = importlib.util.spec_from_file_location("lower_email_unique_migration", path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_model_stores_the_address_lower_case_and_trimmed() -> None:
    user = User(email="  Mixed.Case@Example.COM ")
    assert user.email == "mixed.case@example.com"
    user.email = "Other@Example.com"
    assert user.email == "other@example.com"


async def test_create_stores_lower_case_and_lookup_ignores_case(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, email="Person.One@Example.COM")
    assert user.email == "person.one@example.com"
    found = await user_queries.get_user_by_email(
        session=db_async, email="PERSON.one@example.com"
    )
    assert found is not None
    assert found.id == user.id


async def test_the_database_refuses_a_case_twin(db_async: AsyncSession) -> None:
    first = await make_user(db_async)
    second = await make_user(db_async)
    with pytest.raises(IntegrityError):
        # Plain SQL skips the model's lower-casing, so only the index can refuse it.
        await db_async.execute(
            text('UPDATE "user" SET email = :email WHERE id = :id'),
            {"email": first.email.upper(), "id": second.id},
        )
    await db_async.rollback()


async def test_the_index_exists(db_async: AsyncSession) -> None:
    def names(sync_session) -> set[str]:
        return {
            index["name"]
            for index in inspect(sync_session.connection()).get_indexes("user")
        }

    assert "uq_user_email_lower" in await db_async.run_sync(names)


async def test_migration_lower_cases_stored_addresses(db_async: AsyncSession) -> None:
    migration = _migration()
    user = await make_user(db_async)
    await db_async.execute(
        text('UPDATE "user" SET email = :email WHERE id = :id'),
        {"email": "Legacy.Mixed@Example.com", "id": user.id},
    )
    await db_async.execute(text(migration.LOWER_SQL))
    stored = await db_async.scalar(
        text('SELECT email FROM "user" WHERE id = :id'), {"id": user.id}
    )
    assert stored == "legacy.mixed@example.com"
    await db_async.rollback()


async def test_migration_counts_case_clashes_without_naming_them(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    migration = _migration()
    first = await make_user(db_async)
    second = await make_user(db_async)
    # Rolled back below: DDL is transactional in PostgreSQL.
    await db_async.execute(text("DROP INDEX uq_user_email_lower"))
    await db_async.execute(
        text('UPDATE "user" SET email = :email WHERE id = :id'),
        {"email": first.email.upper(), "id": second.id},
    )
    assert await db_async.scalar(text(migration.CLASH_SQL)) == 1

    class FakeResult:
        def scalar_one(self) -> int:
            return 2

    class FakeBind:
        def execute(self, _statement: object) -> FakeResult:
            return FakeResult()

    monkeypatch.setattr(migration.op, "get_bind", lambda: FakeBind())
    with pytest.raises(RuntimeError, match=r"^2 email address") as error:
        migration.upgrade()
    assert "@" not in str(error.value)
    await db_async.rollback()
