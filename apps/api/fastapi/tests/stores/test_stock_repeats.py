import asyncio
import uuid
from dataclasses import dataclass, replace
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User, UserRoleAssignment
from src.database import async_session_factory
from src.stores.exceptions import StoresStateError
from src.stores.models import StockLevel, StockMovement
from src.stores.schemas import RequisitionPublic, StockMovementPublic
from src.utils.datetime import utc_now
from tests.stores.test_stores import (
    API,
    auth,
    keeper,
    level,
    staff,
    stocked_item,
    submitted,
)
from tests.utils.lock_waits import wait_until_blocked


@dataclass(frozen=True)
class Booking:
    user: User
    url: str
    body: dict[str, Any]
    item_id: str
    location_id: str
    status: int

    async def post(
        self,
        client: httpx.AsyncClient,
        *,
        key: str | None = "booking-1",
        user: User | None = None,
        **changes: Any,
    ) -> httpx.Response:
        headers = auth(user or self.user)
        if key is not None:
            headers["Idempotency-Key"] = key
        return await client.post(self.url, headers=headers, json=self.body | changes)

    async def assert_stock(
        self, db: AsyncSession, quantity: int, movements: int
    ) -> None:
        assert await level(db, self.item_id, self.location_id) == quantity
        count = await db.scalar(
            select(func.count())
            .select_from(StockMovement)
            .where(
                StockMovement.item_id == uuid.UUID(self.item_id),
                StockMovement.location_id == uuid.UUID(self.location_id),
            )
        )
        assert count == movements


async def approved_request(
    db: AsyncSession, client: httpx.AsyncClient, item_id: str
) -> dict:
    requester = await staff(db, "dept_supply", "stores.view", "stores.request")
    approver = await staff(db, "dept_supply", "stores.view", "stores.approve")
    req = await submitted(client, requester, item_id)
    approved = await client.post(
        f"{API}/requisitions/{req['id']}/approve", headers=auth(approver), json={}
    )
    assert approved.status_code == 200, approved.text
    return approved.json()


async def booking_for(
    db: AsyncSession, client: httpx.AsyncClient, kind: str
) -> Booking:
    store = await keeper(db)
    item_id, location_id = await stocked_item(client, store)
    if kind == "deliver":
        req = await approved_request(db, client, item_id)
        return Booking(
            store,
            f"{API}/requisitions/{req['id']}/deliver",
            {
                "location_id": location_id,
                "lines": [{"line_id": req["lines"][0]["id"], "quantity": 4}],
            },
            item_id,
            location_id,
            200,
        )
    return Booking(
        store,
        f"{API}/stock-movements",
        {
            "item_id": item_id,
            "location_id": location_id,
            "kind": kind,
            "quantity": 4,
            "reason": "Stock check",
        },
        item_id,
        location_id,
        201,
    )


def assert_replay(first: httpx.Response, replay: httpx.Response, status: int) -> None:
    assert first.status_code == replay.status_code == status
    assert "Idempotency-Replayed" not in first.headers
    assert replay.headers["Idempotency-Replayed"] == "true"
    assert first.json() == replay.json()


@pytest.mark.parametrize(
    ("kind", "balance"),
    [("RECEIPT", 54), ("ISSUE", 46), ("ADJUSTMENT", 4), ("deliver", 46)],
)
async def test_repeat_returns_the_same_booking_once(
    db_async: AsyncSession, async_client: httpx.AsyncClient, kind: str, balance: int
) -> None:
    booking = await booking_for(db_async, async_client, kind)
    first = await booking.post(async_client)
    repeat = await booking.post(async_client)
    assert_replay(first, repeat, booking.status)
    if kind == "deliver":
        assert repeat.json()["status"] == "PARTIALLY_DELIVERED"
        current = await async_client.get(
            booking.url.removesuffix("/deliver"), headers=auth(booking.user)
        )
        assert current.status_code == 200
        assert current.json()["lines"][0]["delivered_quantity"] == 4
    await booking.assert_stock(db_async, balance, 2)


async def test_changed_quantity_conflicts(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    booking = await booking_for(db_async, async_client, "RECEIPT")
    assert (await booking.post(async_client)).status_code == 201
    changed = await booking.post(async_client, quantity=5)
    assert changed.status_code == 409
    await booking.assert_stock(db_async, 54, 2)


async def test_delivery_key_includes_the_requisition(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    booking = await booking_for(db_async, async_client, "deliver")
    other = await approved_request(db_async, async_client, booking.item_id)
    assert (await booking.post(async_client)).status_code == 200
    changed = replace(booking, url=f"{API}/requisitions/{other['id']}/deliver")
    assert (await changed.post(async_client)).status_code == 409
    await booking.assert_stock(db_async, 46, 2)


@pytest.mark.parametrize(("kind", "balance"), [("RECEIPT", 54), ("deliver", 46)])
async def test_concurrent_repeats_book_once(
    db_async: AsyncSession, async_client: httpx.AsyncClient, kind: str, balance: int
) -> None:
    booking = await booking_for(db_async, async_client, kind)
    async with (
        asyncio.timeout(25),
        asyncio.TaskGroup() as tasks,
        async_session_factory() as held,
    ):
        await held.get_one(
            StockLevel,
            (uuid.UUID(booking.item_id), uuid.UUID(booking.location_id)),
            with_for_update=True,
        )
        first = tasks.create_task(booking.post(async_client))
        second = tasks.create_task(booking.post(async_client))
        await wait_until_blocked(count=2)
    responses = sorted(
        (first.result(), second.result()),
        key=lambda r: "Idempotency-Replayed" in r.headers,
    )
    assert_replay(responses[0], responses[1], booking.status)
    await booking.assert_stock(db_async, balance, 2)


@pytest.mark.parametrize(("kind", "balance"), [("RECEIPT", 54), ("deliver", 46)])
async def test_booking_and_claim_roll_back_together(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    balance: int,
) -> None:
    booking = await booking_for(db_async, async_client, kind)

    def refuse_answer(*_args: object, **_kwargs: object) -> None:
        raise StoresStateError("Booking answer unavailable")

    schema = RequisitionPublic if kind == "deliver" else StockMovementPublic
    with monkeypatch.context() as patch:
        patch.setattr(schema, "model_dump", refuse_answer)
        assert (await booking.post(async_client)).status_code == 409
    await booking.assert_stock(db_async, 50, 1)

    retry = await booking.post(async_client)
    assert retry.status_code == booking.status
    assert "Idempotency-Replayed" not in retry.headers
    await booking.assert_stock(db_async, balance, 2)


async def test_refused_booking_can_be_corrected_with_the_same_key(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    booking = await booking_for(db_async, async_client, "ISSUE")
    refused = await booking.post(async_client, quantity=51)
    assert refused.status_code == 409
    await booking.assert_stock(db_async, 50, 1)

    corrected = await booking.post(async_client)
    assert corrected.status_code == 201
    assert "Idempotency-Replayed" not in corrected.headers
    await booking.assert_stock(db_async, 46, 2)


async def test_unkeyed_bookings_are_independent(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    booking = await booking_for(db_async, async_client, "RECEIPT")
    first = await booking.post(async_client, key=None)
    second = await booking.post(async_client, key=None)
    assert first.status_code == second.status_code == 201
    assert first.json()["id"] != second.json()["id"]
    await booking.assert_stock(db_async, 58, 3)


@pytest.mark.parametrize(("kind", "refusal"), [("RECEIPT", 403), ("deliver", 404)])
async def test_replay_requires_current_authority(
    db_async: AsyncSession, async_client: httpx.AsyncClient, kind: str, refusal: int
) -> None:
    booking = await booking_for(db_async, async_client, kind)
    assert (await booking.post(async_client)).status_code == booking.status
    manage_role_ids = [
        role.id
        for role in booking.user.roles
        if any(permission.key == "stores.manage" for permission in role.permissions)
    ]
    await db_async.execute(
        update(UserRoleAssignment)
        .where(
            UserRoleAssignment.user_id == booking.user.id,
            UserRoleAssignment.role_id.in_(manage_role_ids),
        )
        .values(effective_to=utc_now())
    )
    await db_async.commit()

    replay = await booking.post(async_client)
    unkeyed = await booking.post(async_client, key=None)
    assert replay.status_code == unkeyed.status_code == refusal
    assert "Idempotency-Replayed" not in replay.headers


@pytest.mark.parametrize(("kind", "balance"), [("RECEIPT", 54), ("deliver", 46)])
async def test_a_key_is_tied_to_the_original_caller(
    db_async: AsyncSession, async_client: httpx.AsyncClient, kind: str, balance: int
) -> None:
    booking = await booking_for(db_async, async_client, kind)
    other = await keeper(db_async)
    assert (await booking.post(async_client)).status_code == booking.status
    response = await booking.post(async_client, user=other)
    assert response.status_code == 409
    assert "Idempotency-Replayed" not in response.headers
    await booking.assert_stock(db_async, balance, 2)
