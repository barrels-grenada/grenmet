"""Follow-ups to short booking references (issue #2118).

Covers the block allocator the Acuity import uses, the batched worker backfill for
bookings that an old release inserts during a rolling deploy, and the migration that
rebuilds ``ix_booking_org_reference`` when an interrupted build left it invalid.
"""

from types import ModuleType

import httpx
import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.bookings import references
from src.bookings.models import Booking, BookingProfile
from src.database import async_session_factory, engine
from tests.bookings.test_public_bookings import _book, _slots, _studio

REPAIR = "bookingrefindexrepair20261129"
INDEX_VALID = (
    "SELECT i.indisvalid FROM pg_index i "
    "WHERE i.indexrelid = 'bookings.ix_booking_org_reference'::regclass"
)
INDEX_OID = "SELECT 'bookings.ix_booking_org_reference'::regclass::oid"


async def _profile(db: AsyncSession, org_id: str) -> BookingProfile:
    profile = await db.scalar(
        select(BookingProfile)
        .where(BookingProfile.organisation_id == org_id)
        .execution_options(populate_existing=True)
    )
    assert profile is not None
    return profile


async def _ordered_bookings(db: AsyncSession, org_id: str) -> list[Booking]:
    return list(
        await db.scalars(
            select(Booking)
            .where(Booking.organisation_id == org_id)
            .order_by(Booking.created_at, Booking.id)
            .execution_options(populate_existing=True)
        )
    )


async def _leftover_bookings(
    db: AsyncSession, async_client: httpx.AsyncClient, count: int
) -> tuple[str, str]:
    """Book ``count`` appointments, then put the business back as an old release
    leaves it: bookings with no reference and the counter at its first number."""
    studio = await _studio(db, async_client)
    slots = await _slots(async_client, studio)
    # Slots six apart are clear of each other, buffers included (see test_short_references).
    for index in (0, 6)[:count]:
        assert (await _book(async_client, studio, slots[index])).status_code == 201
    await db.execute(
        update(Booking)
        .where(Booking.organisation_id == studio.org_id)
        .values(reference=None)
    )
    await db.execute(
        update(BookingProfile)
        .where(BookingProfile.organisation_id == studio.org_id)
        .values(reference_prefix=None, reference_next=references.FIRST_NUMBER)
    )
    await db.commit()
    return studio.org_id, studio.slug


async def test_reserve_takes_consecutive_numbers_in_one_step(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    profile = await _profile(db_async, studio.org_id)

    prefix, first = await references.reserve(db_async, profile, 3)
    assert prefix == references.prefix_for_slug(studio.slug)
    assert first == references.FIRST_NUMBER
    assert await references.next_reference(db_async, profile) == f"{prefix}-1004"
    # Reserving nothing leaves the counter where it is.
    assert await references.reserve(db_async, profile, 0) == (prefix, 1005)
    assert (await _profile(db_async, studio.org_id)).reference_next == 1005


async def test_organisation_backfill_is_batched_and_idempotent(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    org_id, slug = await _leftover_bookings(db_async, async_client, 2)

    counts = []
    for _ in range(3):
        async with async_session_factory() as session:
            counts.append(
                await references.backfill_organisation(session, org_id, limit=1)
            )
            await session.commit()
    assert counts == [1, 1, 0]

    prefix = references.prefix_for_slug(slug)
    rows = await _ordered_bookings(db_async, org_id)
    assert [row.reference for row in rows] == [f"{prefix}-1001", f"{prefix}-1002"]
    profile = await _profile(db_async, org_id)
    assert profile.reference_prefix == prefix
    assert profile.reference_next == 1003


async def test_pending_backfill_numbers_leftovers_then_finds_nothing(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    org_id, slug = await _leftover_bookings(db_async, async_client, 2)

    assert (
        await references.backfill_pending(async_session_factory, organisations=10) == 2
    )
    assert (
        await references.backfill_pending(async_session_factory, organisations=10) == 0
    )

    prefix = references.prefix_for_slug(slug)
    rows = await _ordered_bookings(db_async, org_id)
    assert [row.reference for row in rows] == [f"{prefix}-1001", f"{prefix}-1002"]


async def test_a_booking_inserted_by_an_old_release_gets_the_next_number(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    org_id, slug = await _leftover_bookings(db_async, async_client, 2)
    await references.backfill_pending(async_session_factory, organisations=10)

    # Stands in for a booking the previous release wrote with no reference.
    late = (await _ordered_bookings(db_async, org_id))[0]
    await db_async.execute(
        update(Booking).where(Booking.id == late.id).values(reference=None)
    )
    await db_async.commit()

    assert (
        await references.backfill_pending(async_session_factory, organisations=10) == 1
    )
    prefix = references.prefix_for_slug(slug)
    assert (await _ordered_bookings(db_async, org_id))[0].reference == f"{prefix}-1003"
    assert (await _profile(db_async, org_id)).reference_next == 1004


def _migration_module(revision: str) -> ModuleType:
    target = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(revision)
    assert target is not None
    return target.module


def _run_upgrade(module: ModuleType) -> None:
    """Run ``upgrade()`` as alembic does: inside its transaction, on a sync connection."""
    with engine.connect() as raw:
        raw.commit()
        context = MigrationContext.configure(raw)
        with Operations.context(context), context.begin_transaction():
            module.upgrade()
        raw.commit()


def _scalar(query: str) -> object:
    with engine.connect() as raw:
        value = raw.execute(text(query)).scalar()
        raw.commit()
        return value


@pytest.fixture
async def reset_database(db_async: AsyncSession) -> None:
    """Reset and seed the database (#2602), then release its connection.

    ``REINDEX ... CONCURRENTLY`` waits for every open transaction, including the
    one ``db_async`` leaves open, so the session is closed first.
    """
    await db_async.close()


def test_repair_migration_sits_on_the_current_head() -> None:
    assert _migration_module(REPAIR).down_revision == "eventsorglinks20261130"


@pytest.mark.usefixtures("reset_database")
def test_repair_leaves_a_valid_index_alone() -> None:
    oid_before = _scalar(INDEX_OID)
    _run_upgrade(_migration_module(REPAIR))
    assert _scalar(INDEX_OID) == oid_before
    assert _scalar(INDEX_VALID) is True


@pytest.mark.usefixtures("reset_database")
def test_repair_rebuilds_an_index_an_interrupted_build_left_invalid() -> None:
    with engine.connect() as raw:
        raw.execute(
            text(
                "UPDATE pg_index SET indisvalid = false "
                "WHERE indexrelid = 'bookings.ix_booking_org_reference'::regclass"
            )
        )
        raw.commit()
    assert _scalar(INDEX_VALID) is False

    _run_upgrade(_migration_module(REPAIR))

    assert _scalar(INDEX_VALID) is True
