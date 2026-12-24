"""The page that names the budget deputy says whether that person can sign, and how many
requests wait (#1894)."""

import httpx
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.staff.models import EmploymentRecord, EmploymentStatus
from src.stores import budget_signers
from src.stores import notifications as n
from tests.stores.budget_support import (
    ALL,
    API,
    DEPUTY_ADMIN,
    GENERAL,
    READ,
    WRITE,
    act,
    asked,
    auth,
    deputy_admin,
    director,
    manager,
    name_deputy,
    person,
    read,
    requester,
    told,
)


async def _leaves(db: AsyncSession, user: User, *, back: bool = False) -> None:
    await db.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == user.id)
        .values(status=EmploymentStatus.ACTIVE if back else EmploymentStatus.TERMINATED)
    )
    await db.commit()


async def test_the_administrator_sees_and_hears_whether_the_deputy_can_sign(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    deputy = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, deputy)
    keeper = await deputy_admin(db_async)
    boss = await person(db_async, "dept_hq", READ, WRITE, GENERAL, scope=ALL)
    signers = (
        await manager(db_async, "dept_hq"),
        await director(db_async, "dept_hq"),
    )
    sent = await asked(async_client, boss, submit=True)
    for signer in signers:
        done = await act(async_client, signer, sent["id"], "approve")
        assert done.status_code == 200, done.text

    async def shown() -> tuple[bool, int, int]:
        answer = await async_client.get(f"{API}/budget-deputy", headers=auth(keeper))
        body = answer.json()
        return (
            body["can_sign"],
            body["waiting_count"],
            body["waiting_for_nobody_count"],
        )

    assert await shown() == (True, 1, 0)
    assert await budget_signers.sweep(db_async) == 0

    await _leaves(db_async, deputy)
    assert await shown() == (False, 1, 0)
    # The deputy and the request that waits for them.
    assert await budget_signers.sweep(db_async) == 2
    assert await budget_signers.sweep(db_async) == 0
    [notice] = await told(db_async, keeper, n.BUDGET_DEPUTY_CHANGED)
    assert (notice.link_path or "").endswith("/budget/deputy")
    assert "can no longer sign" in notice.title
    assert notice.body.startswith("1 budget request")
    assert deputy.full_name not in f"{notice.title} {notice.body}"
    assert len(await told(db_async, boss, n.BUDGET_NOBODY_ASKER)) == 1

    await _leaves(db_async, deputy, back=True)
    assert await budget_signers.sweep(db_async) == 2
    assert len(await told(db_async, keeper, n.BUDGET_DEPUTY_CHANGED)) == 2


async def test_requests_of_an_earlier_deputy_are_counted(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    earlier = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, earlier)
    boss = await person(db_async, "dept_hq", READ, WRITE, GENERAL, scope=ALL)
    signers = (
        await manager(db_async, "dept_hq"),
        await director(db_async, "dept_hq"),
    )
    sent = await asked(async_client, boss, submit=True)
    for signer in signers:
        await act(async_client, signer, sent["id"], "approve")
    await name_deputy(db_async, async_client, await person(db_async, "dept_a", READ))
    keeper = await deputy_admin(db_async)

    async def counts() -> tuple[int, int, int]:
        body = (
            await async_client.get(f"{API}/budget-deputy", headers=auth(keeper))
        ).json()
        return (
            body["waiting_count"],
            body["waiting_for_other_count"],
            body["waiting_for_nobody_count"],
        )

    assert await counts() == (0, 1, 0)
    await _leaves(db_async, earlier)
    assert await counts() == (0, 0, 1)


async def test_naming_a_deputy_clears_the_mark(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    first = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, first)
    boss = await person(db_async, "dept_hq", READ, WRITE, GENERAL, scope=ALL)
    signers = (
        await manager(db_async, "dept_hq"),
        await director(db_async, "dept_hq"),
    )
    sent = await asked(async_client, boss, submit=True)
    for signer in signers:
        await act(async_client, signer, sent["id"], "approve")
    await _leaves(db_async, first)
    await budget_signers.sweep(db_async)
    second = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, second)
    assert (await read(async_client, boss, sent["id"])).json()[
        "nobody_can_sign"
    ] is False
    assert await budget_signers.sweep(db_async) == 0
    # Told by the notice of the naming, not by a second one.
    assert await told(db_async, second, n.BUDGET_WAITING_GENERAL) == []


async def test_only_who_names_the_deputy_reads_the_counts(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    keeper = await person(db_async, "dept_hq", DEPUTY_ADMIN, scope=ALL)
    empty = await async_client.get(f"{API}/budget-deputy", headers=auth(keeper))
    assert empty.json()["can_sign"] is False
    refused = await async_client.get(
        f"{API}/budget-deputy", headers=auth(await requester(db_async))
    )
    assert refused.status_code == 403
