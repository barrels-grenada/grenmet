"""The contactphone20261206 data migration copies GMS phone numbers into the Account number.

The copy helper is loaded from the revision file and run inside the test's own
transaction, so nothing it writes outlives the test.
"""

import importlib.util
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.utils.phone import grenada_local_phone, normalise_phone
from tests.factories import make_user

REVISION_PATH = (
    Path(__file__).parents[2]
    / "alembic/versions/2026-12-06_contact_phone_from_profile.py"
)


def _load_migration():
    spec = importlib.util.spec_from_file_location(
        "contact_phone_migration", REVISION_PATH
    )
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


async def _set_profile_phone(db: AsyncSession, user_id, phone: str | None) -> None:
    """Make sure the person has an HR profile row and set its legacy phone."""
    await db.execute(
        text(
            "INSERT INTO hr.user_profile (id, user_id, phone, created_at, updated_at) "
            "VALUES (gen_random_uuid(), :user_id, :phone, now(), now()) "
            "ON CONFLICT (user_id) DO UPDATE SET phone = EXCLUDED.phone"
        ),
        {"user_id": user_id, "phone": phone},
    )


async def _run_copy(db: AsyncSession) -> dict[str, int]:
    migration = _load_migration()
    return await db.run_sync(
        lambda sync: migration.copy_profile_phones(sync.connection())
    )


async def _contact_phone(db: AsyncSession, user_id) -> str | None:
    await db.flush()
    return await db.scalar(
        text('SELECT contact_phone FROM "user" WHERE id = :id'), {"id": user_id}
    )


async def _profile_phone(db: AsyncSession, user_id) -> str | None:
    await db.flush()
    return await db.scalar(
        text("SELECT phone FROM hr.user_profile WHERE user_id = :id"), {"id": user_id}
    )


async def test_an_empty_account_phone_gets_the_profile_phone(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    await _set_profile_phone(db_async, user.id, "+1 473 440 1234")

    counts = await _run_copy(db_async)

    assert await _contact_phone(db_async, user.id) == "+14734401234"
    assert counts["copied"] >= 1


async def test_an_account_phone_the_person_set_is_never_overwritten(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    user.contact_phone = "+14735550199"
    await db_async.flush()
    await _set_profile_phone(db_async, user.id, "+1 473 440 1234")

    counts = await _run_copy(db_async)

    assert await _contact_phone(db_async, user.id) == "+14735550199"
    assert counts["kept_account_phone"] >= 1


async def test_an_empty_profile_phone_copies_nothing(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    await _set_profile_phone(db_async, user.id, None)
    await db_async.flush()

    await _run_copy(db_async)

    assert await _contact_phone(db_async, user.id) is None


async def test_a_blank_profile_phone_copies_nothing(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    await _set_profile_phone(db_async, user.id, "   ")
    await db_async.flush()

    await _run_copy(db_async)

    assert await _contact_phone(db_async, user.id) is None


async def test_a_profile_phone_that_cannot_be_normalised_is_counted_and_left(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    await _set_profile_phone(db_async, user.id, "call the office")
    await db_async.flush()

    counts = await _run_copy(db_async)

    assert await _contact_phone(db_async, user.id) is None
    assert counts["not_valid"] >= 1
    row = await db_async.scalar(
        text("SELECT phone FROM hr.user_profile WHERE user_id = :id"), {"id": user.id}
    )
    assert row == "call the office", "the legacy value is kept for a manual fix"


async def test_running_the_copy_twice_changes_nothing(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    await _set_profile_phone(db_async, user.id, "00 1 473 440 1234")

    await _run_copy(db_async)
    first = await _contact_phone(db_async, user.id)
    second_counts = await _run_copy(db_async)

    assert first == "+14734401234"
    assert await _contact_phone(db_async, user.id) == first
    assert second_counts["copied"] == 0


def _app_rule(sample: str) -> str | None:
    """The app's rule for the HR profile (grenada_local_phone, then E.164); None if refused."""
    local = grenada_local_phone(sample)
    if local is not None:
        return local
    try:
        return normalise_phone(sample)
    except ValueError:
        return None


def test_the_migration_normalises_like_the_app() -> None:
    """The migration keeps its own copy of the rules; this pins it to src/utils/phone.py."""
    migration = _load_migration()
    samples = [
        "+1 473 440 1234",
        "00 1 473 440 1234",
        "(473) 440-1234",
        "+1.473.440.1234",
        "440 1234",
        "4401234",
        "473 440 1234",
        "1473 440 1234",
        "14734401234",
        "+0 473 440 1234",
        "call me",
        "   ",
        "+14734401234",
    ]
    for sample in samples:
        assert migration._normalise(sample) == _app_rule(sample), sample


@pytest.mark.parametrize("typed", ["440 1234", "473 440 1234", "1473 440 1234"])
async def test_a_grenadian_local_form_becomes_the_account_number(
    db_async: AsyncSession, typed: str
) -> None:
    user = await make_user(db_async)
    await _set_profile_phone(db_async, user.id, typed)
    await db_async.flush()

    counts = await _run_copy(db_async)

    assert await _contact_phone(db_async, user.id) == "+14734401234"
    assert await _profile_phone(db_async, user.id) is None
    assert counts["copied"] >= 1


async def test_a_copied_number_clears_the_legacy_profile_phone(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    await _set_profile_phone(db_async, user.id, "+1 473 440 1234")
    await db_async.flush()

    await _run_copy(db_async)

    assert await _profile_phone(db_async, user.id) is None


async def test_an_account_number_keeps_the_profile_phone(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    user.contact_phone = "+14735550199"
    await db_async.flush()
    await _set_profile_phone(db_async, user.id, "440 1234")

    await _run_copy(db_async)

    assert await _profile_phone(db_async, user.id) == "440 1234"


async def test_the_copy_runs_in_batches_and_reaches_every_row(
    db_async: AsyncSession,
) -> None:
    migration = _load_migration()
    migration.BATCH_SIZE = 2
    users = [await make_user(db_async) for _ in range(3)]
    for number, user in enumerate(users, start=1):
        await _set_profile_phone(db_async, user.id, f"440 123{number}")
    await db_async.flush()

    counts = await db_async.run_sync(
        lambda sync: migration.copy_profile_phones(sync.connection())
    )

    assert counts["copied"] >= 3
    for user in users:
        assert await _contact_phone(db_async, user.id) is not None
