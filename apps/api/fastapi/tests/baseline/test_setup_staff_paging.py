"""GET /hr/setup/staff: batched lookups and limit/offset paging."""

import pytest
from httpx import AsyncClient
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession

from src.database import async_engine
from tests.baseline.test_org_staff_record import (
    OWN_DEPT,
    OWN_ORG,
    _employee,
    _headers,
    _seed,
)
from tests.factories import make_user

URL = f"/api/v1/hr/setup/staff?organisation_id={OWN_ORG}"


async def _superuser(db: AsyncSession):
    user = await make_user(db)
    user.is_superuser = True
    await db.commit()
    return user


async def _count_statements(client: AsyncClient, headers: dict[str, str]) -> int:
    statements: list[str] = []

    def count(*args: object) -> None:
        statements.append(str(args[2]))

    event.listen(async_engine.sync_engine, "before_cursor_execute", count)
    try:
        response = await client.get(URL, headers=headers)
    finally:
        event.remove(async_engine.sync_engine, "before_cursor_execute", count)
    assert response.status_code == 200, response.text
    return len(statements)


@pytest.mark.asyncio
async def test_statement_count_does_not_grow_with_staff(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _superuser(db_async)
    headers = _headers(admin)
    await _employee(db_async, OWN_DEPT)
    one = await _count_statements(async_client, headers)
    for _ in range(5):
        await _employee(db_async, OWN_DEPT)
    many = await _count_statements(async_client, headers)
    assert one == many


@pytest.mark.asyncio
async def test_limit_and_offset_page_without_overlap(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _superuser(db_async)
    headers = _headers(admin)
    for _ in range(4):
        await _employee(db_async, OWN_DEPT)
    everyone = [
        r["user_id"] for r in (await async_client.get(URL, headers=headers)).json()
    ]
    assert len(everyone) >= 4
    first = (await async_client.get(f"{URL}&limit=2", headers=headers)).json()
    second = (await async_client.get(f"{URL}&limit=2&offset=2", headers=headers)).json()
    assert [r["user_id"] for r in first] == everyone[:2]
    assert [r["user_id"] for r in second] == everyone[2:4]


@pytest.mark.asyncio
@pytest.mark.parametrize("query", ["limit=0", "limit=2001", "offset=-1"])
async def test_paging_bounds_are_validated(
    async_client: AsyncClient, db_async: AsyncSession, query: str
) -> None:
    await _seed(db_async)
    admin = await _superuser(db_async)
    response = await async_client.get(f"{URL}&{query}", headers=_headers(admin))
    assert response.status_code == 422
