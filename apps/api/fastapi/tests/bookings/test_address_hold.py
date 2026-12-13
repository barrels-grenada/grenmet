"""A released booking address is held for 90 days and redirects (#3619).

Moving ``public_slug`` keeps the old address for 90 days: another business cannot take
it, the business itself may take it back, and the booking page for the old address
answers with the business's current page (its ``slug`` names the new address). Every
other public route keeps the plain 404, so nothing is booked at a released address.
"""

import uuid
from datetime import timedelta

import httpx
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src.bookings.models import HeldAddress
from src.bookings.signup import public_slug_for
from src.utils.datetime import utc_now
from tests.bookings.test_public_bookings import API, DAY, Studio, _studio


async def _move(client: httpx.AsyncClient, studio: Studio, slug: str) -> httpx.Response:
    return await client.put(
        f"{API}/org/profile",
        headers=studio.headers,
        json={"public_slug": slug, "display_name": "Moved", "enabled": True},
    )


def _new_slug() -> str:
    return f"moved-{uuid.uuid4().hex[:10]}"


async def test_the_old_address_answers_with_the_new_page_for_90_days(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    new = _new_slug()
    assert (await _move(async_client, studio, new)).status_code == 200

    old_page = await async_client.get(f"{API}/public/{studio.slug}")
    assert old_page.status_code == 200, old_page.text
    assert old_page.json()["slug"] == new
    assert (await async_client.get(f"{API}/public/{new}")).json()["slug"] == new

    held = await db_async.get(HeldAddress, studio.slug)
    assert held is not None
    assert (
        timedelta(days=89, hours=23) < held.held_until - utc_now() <= timedelta(days=90)
    )


async def test_nothing_else_is_served_at_the_old_address(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _move(async_client, studio, _new_slug())
    response = await async_client.get(
        f"{API}/public/{studio.slug}/availability",
        params={"service_id": studio.service_id, "first_day": DAY, "last_day": DAY},
    )
    assert response.status_code == 404


async def test_another_business_cannot_take_a_held_address(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    first = await _studio(db_async, async_client)
    second = await _studio(db_async, async_client)
    await _move(async_client, first, _new_slug())
    taken = await _move(async_client, second, first.slug)
    assert taken.status_code == 409, taken.text
    assert (
        await async_client.get(f"{API}/org/profile", headers=second.headers)
    ).json()["public_slug"] == second.slug


async def test_the_business_can_take_its_address_back(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    new = _new_slug()
    await _move(async_client, studio, new)
    assert (await _move(async_client, studio, studio.slug)).status_code == 200
    assert await db_async.get(HeldAddress, studio.slug) is None
    # The address it left this time is now the one held.
    assert (await async_client.get(f"{API}/public/{new}")).json()["slug"] == studio.slug


async def test_a_later_move_still_redirects_the_first_address(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _move(async_client, studio, _new_slug())
    last = _new_slug()
    await _move(async_client, studio, last)
    assert (await async_client.get(f"{API}/public/{studio.slug}")).json()[
        "slug"
    ] == last


async def test_an_expired_hold_frees_the_address_and_stops_the_redirect(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    first = await _studio(db_async, async_client)
    second = await _studio(db_async, async_client)
    await _move(async_client, first, _new_slug())
    await db_async.execute(
        update(HeldAddress)
        .where(HeldAddress.slug == first.slug)
        .values(held_until=utc_now() - timedelta(minutes=1))
    )
    await db_async.commit()
    assert (await async_client.get(f"{API}/public/{first.slug}")).status_code == 404
    assert (await _move(async_client, second, first.slug)).status_code == 200
    assert await db_async.get(HeldAddress, first.slug) is None


async def test_a_disabled_business_does_not_redirect(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await async_client.put(
        f"{API}/org/profile",
        headers=studio.headers,
        json={"public_slug": _new_slug(), "display_name": "Off", "enabled": False},
    )
    assert (await async_client.get(f"{API}/public/{studio.slug}")).status_code == 404


async def test_a_sign_up_name_skips_a_held_address(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _move(async_client, studio, _new_slug())
    assert await public_slug_for(db_async, studio.slug) != studio.slug


async def test_a_business_holds_at_most_five_released_addresses(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    for _ in range(5):
        assert (await _move(async_client, studio, _new_slug())).status_code == 200
    refused = await _move(async_client, studio, _new_slug())
    assert refused.status_code == 409, refused.text
    assert "5 released booking addresses" in refused.text
    # Nothing changed: the studio keeps its current address.
    # An expired hold frees a place.
    await db_async.execute(
        update(HeldAddress)
        .where(HeldAddress.organisation_id == studio.org_id)
        .values(held_until=utc_now() - timedelta(minutes=1))
    )
    await db_async.commit()
    assert (await _move(async_client, studio, _new_slug())).status_code == 200


async def test_releasing_the_same_address_again_does_not_count_twice(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    for _ in range(4):
        await _move(async_client, studio, _new_slug())
    # Back to the original and away again: its hold restarts, the count stays 5.
    await _move(async_client, studio, studio.slug)
    assert (await _move(async_client, studio, _new_slug())).status_code == 200


async def test_expired_holds_of_the_organisation_are_deleted_on_a_move(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _move(async_client, studio, _new_slug())
    await db_async.execute(
        update(HeldAddress)
        .where(HeldAddress.slug == studio.slug)
        .values(held_until=utc_now() - timedelta(minutes=1))
    )
    await db_async.commit()
    await _move(async_client, studio, _new_slug())
    assert await db_async.get(HeldAddress, studio.slug) is None
