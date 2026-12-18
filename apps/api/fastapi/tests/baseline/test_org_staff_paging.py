"""GET /hr/org/staff: limit/offset paging, same convention as /hr/setup/staff."""

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from tests.baseline.test_org_staff_record import (
    FOREIGN_ORG,
    OWN_DEPT,
    OWN_ORG,
    _employee,
    _headers,
    _seed,
)
from tests.factories import make_user

URL = f"/api/v1/hr/org/staff?organisation_id={OWN_ORG}"


async def _superuser(db: AsyncSession):
    user = await make_user(db)
    user.is_superuser = True
    await db.commit()
    return user


@pytest.mark.asyncio
async def test_limit_and_offset_page_without_overlap(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    headers = _headers(await _superuser(db_async))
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
    beyond = await async_client.get(f"{URL}&offset=1000", headers=headers)
    assert beyond.status_code == 200
    assert beyond.json() == []


@pytest.mark.asyncio
@pytest.mark.parametrize("query", ["limit=0", "limit=2001", "offset=-1"])
async def test_paging_bounds_are_validated(
    async_client: AsyncClient, db_async: AsyncSession, query: str
) -> None:
    await _seed(db_async)
    headers = _headers(await _superuser(db_async))
    response = await async_client.get(f"{URL}&{query}", headers=headers)
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_paging_keeps_organisation_scoping(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    headers = _headers(await _superuser(db_async))
    own = await _employee(db_async, OWN_DEPT)
    page = (await async_client.get(f"{URL}&limit=2000", headers=headers)).json()
    assert str(own.id) in {r["user_id"] for r in page}
    other = await async_client.get(
        f"/api/v1/hr/org/staff?organisation_id={FOREIGN_ORG}&limit=1", headers=headers
    )
    assert other.status_code == 200
    assert str(own.id) not in {r["user_id"] for r in other.json()}
