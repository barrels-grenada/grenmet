"""The public file route refuses a booking upload nothing references (#2014).

A removed logo, cover or gallery photograph used to stay public until the hourly
sweep deleted it, up to 25 hours later. Now ``GET /storage/public/{id}`` answers 404
as soon as no reference column points at a ``booking-*`` upload, except during a
short preview window after upload so Studio can show a file before it is saved.
"""

import uuid
from collections.abc import Iterator
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import delete, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.bookings.models import BookingProfile, GalleryPhoto
from src.model_registry import import_all_models
from src.storage import service as storage
from src.storage import sweep, uploads
from tests.bookings.test_business_cover import _body
from tests.bookings.test_public_bookings import _studio
from tests.organisations.support import make_org
from tests.storage.test_upload_sweep import FakeStore, _upload


@pytest.fixture(autouse=True)
def store(monkeypatch: pytest.MonkeyPatch) -> Iterator[FakeStore]:
    fake = FakeStore()
    monkeypatch.setattr(storage, "storage_service", fake)
    return fake


def _public(upload_id: uuid.UUID) -> str:
    return f"/api/v1/storage/public/{upload_id}"


async def _status(client: httpx.AsyncClient, upload_id: uuid.UUID) -> int:
    response = await client.get(_public(upload_id), follow_redirects=False)
    return response.status_code


async def test_a_removed_gallery_photo_stops_opening_at_once(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org = await make_org(db_async, f"Gallery {uuid.uuid4().hex[:6]}")
    row = await _upload(db_async, org.id, purpose="booking-gallery")
    db_async.add(GalleryPhoto(organisation_id=org.id, file_id=row.id, sort_order=0))
    await db_async.commit()

    assert await _status(async_client, row.id) == 307

    await db_async.execute(delete(GalleryPhoto).where(GalleryPhoto.file_id == row.id))
    await db_async.commit()

    # The sweep has not run: the row and the object still exist, but nothing serves it.
    assert await _status(async_client, row.id) == 404


@pytest.mark.parametrize(
    "purpose", ["booking-logo", "booking-cover", "booking-gallery"]
)
async def test_an_old_unreferenced_booking_upload_is_not_served(
    async_client: httpx.AsyncClient, db_async: AsyncSession, purpose: str
) -> None:
    org = await make_org(db_async, f"Unreferenced {purpose}")
    row = await _upload(db_async, org.id, purpose=purpose)

    assert await _status(async_client, row.id) == 404


async def test_a_new_upload_is_served_for_its_preview_before_it_is_saved(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org = await make_org(db_async, f"Preview {uuid.uuid4().hex[:6]}")
    inside = await _upload(
        db_async,
        org.id,
        purpose="booking-cover",
        created_ago=timedelta(minutes=10),
        completed_ago=timedelta(minutes=9),
    )
    outside = await _upload(
        db_async,
        org.id,
        purpose="booking-cover",
        created_ago=uploads.BOOKING_PREVIEW_GRACE + timedelta(minutes=2),
        completed_ago=uploads.BOOKING_PREVIEW_GRACE + timedelta(minutes=1),
    )

    assert await _status(async_client, inside.id) == 307
    assert await _status(async_client, outside.id) == 404


async def test_other_public_purposes_are_not_checked(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """The check is scoped to booking uploads, so a bug in it cannot blank an
    organiser logo or a listing image."""
    org = await make_org(db_async, f"Organiser {uuid.uuid4().hex[:6]}")
    row = await _upload(db_async, org.id, purpose="organiser-logo", app="events")

    assert await _status(async_client, row.id) == 307


async def test_a_missing_or_pending_file_is_still_404(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org = await make_org(db_async, f"Pending {uuid.uuid4().hex[:6]}")
    pending = await _upload(
        db_async,
        org.id,
        purpose="booking-gallery",
        status="pending",
        created_ago=timedelta(minutes=1),
        completed_ago=None,
    )

    assert await _status(async_client, pending.id) == 404
    assert await _status(async_client, uuid.uuid4()) == 404


@pytest.mark.parametrize(
    ("purpose", "column"),
    [("booking-logo", "logo_file_id"), ("booking-cover", "cover_file_id")],
)
async def test_a_saved_logo_or_cover_is_served_until_it_is_cleared(
    async_client: httpx.AsyncClient, db_async: AsyncSession, purpose: str, column: str
) -> None:
    """An old file the profile points at is served; clearing the pointer stops it."""
    studio = await _studio(db_async, async_client)
    await async_client.put(
        "/api/v1/bookings/org/profile", headers=studio.headers, json=_body(studio)
    )
    row = await _upload(db_async, studio.org_id, purpose=purpose)
    await db_async.execute(
        update(BookingProfile)
        .where(BookingProfile.organisation_id == studio.org_id)
        .values({column: row.id})
    )
    await db_async.commit()

    assert await _status(async_client, row.id) == 307

    await db_async.execute(
        update(BookingProfile)
        .where(BookingProfile.organisation_id == studio.org_id)
        .values({column: None})
    )
    await db_async.commit()

    assert await _status(async_client, row.id) == 404


def test_every_reference_column_has_an_index_led_by_it() -> None:
    """The public route runs one lookup per reference column on every read of an old
    booking file, so each column needs its own index."""
    import_all_models()
    for column in sweep.reference_columns():
        table = column.property.columns[0].table
        led = [ix for ix in table.indexes if next(iter(ix.columns)).name == column.key]
        assert led, f"{table.fullname}.{column.key} has no index led by it"
