"""The same new budget request sent twice is one request (#1894)."""

import asyncio

import httpx
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.stores.models import BudgetRequest
from tests.stores.budget_support import (
    API,
    BODY,
    act,
    auth,
    requester,
)


async def _send(
    client: httpx.AsyncClient, user: User, key: str | None, **changes: object
) -> httpx.Response:
    headers = auth(user) | ({"Idempotency-Key": key} if key else {})
    return await client.post(
        f"{API}/budget-requests", headers=headers, json={**BODY, **changes}
    )


async def test_the_same_new_request_twice_is_one_request(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    first = await _send(async_client, user, "one-try")
    assert first.status_code == 201, first.text
    await act(async_client, user, first.json()["id"], "submit")
    again = await _send(async_client, user, "one-try")
    assert again.status_code == 201, again.text
    # The first one, as it is now: not a copy of the first answer.
    assert again.json()["id"] == first.json()["id"]
    assert again.json()["status"] != "draft"
    count = await db_async.scalar(
        select(func.count())
        .select_from(BudgetRequest)
        .where(BudgetRequest.requester_user_id == user.id)
    )
    assert count == 1


async def test_two_tries_at_once_make_one_request(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    answers = await asyncio.gather(
        *(_send(async_client, user, "at-once") for _ in range(4))
    )
    assert {a.status_code for a in answers} == {201}
    assert len({a.json()["id"] for a in answers}) == 1


async def test_a_key_belongs_to_one_person_and_one_content(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    first = await _send(async_client, user, "shared")
    changed = await _send(async_client, user, "shared", item="Chairs")
    assert changed.status_code == 409
    other = await _send(async_client, await requester(db_async), "shared")
    assert other.status_code == 201
    assert other.json()["id"] != first.json()["id"]
    assert (await _send(async_client, user, None)).status_code == 400
