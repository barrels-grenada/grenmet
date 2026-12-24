"""Programme access, safe owner choices and the issue list."""

from datetime import timedelta

import httpx
import pytest
from sqlalchemy import event, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.database import async_engine
from src.organisations.models import Membership, MembershipStatus
from src.utils.timezones import local_today
from tests.cases.test_cases_safety import API, _assess, _case, _status, _world
from tests.factories import drop_name
from tests.organisations.support import headers_for

pytestmark = pytest.mark.asyncio


async def test_only_my_programme_keys(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async, apps=("safety", "incidents"))
    path = f"{API}/me"
    officer = await async_client.get(path, headers=world.h(world.officer))
    assert officer.json() == {
        "permission_keys": ["safety.cases.read", "safety.cases.write"]
    }
    owner = await async_client.get(path, headers=world.h(world.owner))
    keys = owner.json()["permission_keys"]
    assert keys == sorted(k for k in keys if k.startswith("safety."))
    assert "safety.risk.accept" in keys
    assert "safety.actions.verify" in keys


@pytest.mark.parametrize("route", ["me", "members", "work"])
async def test_programme_reads_require_membership_entitlement_and_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession, route: str
) -> None:
    world = await _world(db_async)
    other = await _world(db_async, apps=())
    for headers, expected in (
        (headers_for(other.owner, world.org_id), 404),
        (other.h(other.owner), 403),
        (world.h(world.plain), 403),
    ):
        response = await async_client.get(f"{API}/{route}", headers=headers)
        assert response.status_code == expected
    unknown = await async_client.get(
        f"/api/v1/cases/org/aviation-security/{route}", headers=world.h(world.owner)
    )
    assert unknown.status_code == 404


async def test_writer_can_search_only_active_members_by_display_name(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _world(db_async)
    removed = await db_async.scalar(
        select(Membership).where(Membership.user_id == world.plain.id)
    )
    assert removed is not None
    removed.status = MembershipStatus.REMOVED.value
    world.manager.first_name = "Duty"
    world.officer.first_name = "Shift"
    hidden = await drop_name(db_async, world.owner)
    path = f"{API}/members"
    headers = world.h(world.officer)
    page = await async_client.get(
        path, headers=headers, params={"size": 1, "q": "USER"}
    )
    assert page.json() == {
        "data": [
            {
                "user_id": str(world.manager.id),
                "name": "Duty User",
                "can_open_issues": True,
            }
        ],
        "page": 1,
        "size": 1,
        "count": 2,
    }
    found = await async_client.get(path, headers=headers, params={"q": "shift us"})
    assert [m["name"] for m in found.json()["data"]] == ["Shift User"]
    unnamed = await async_client.get(path, headers=headers)
    assert unnamed.json()["count"] == 3
    # Somebody without a name to show comes last.
    assert [(m["user_id"], m["name"]) for m in unnamed.json()["data"]] == [
        (str(world.manager.id), "Duty User"),
        (str(world.officer.id), "Shift User"),
        (str(world.owner.id), None),
    ]
    assert hidden not in unnamed.text
    world.manager.is_active = False
    await db_async.commit()
    for term in (hidden, "%", "_", "@", "Duty"):
        empty = await async_client.get(path, headers=headers, params={"q": term})
        assert empty.json()["count"] == 0
    large = await async_client.get(path, headers=headers, params={"size": 1001})
    assert large.status_code == 422


async def test_page_summaries_use_constant_queries(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    headers = world.h(world.officer)
    path = f"{API}/cases"
    case_id = (await _case(async_client, world))["id"]
    statements: list[str] = []

    def count(*args: object) -> None:
        statements.append(str(args[2]))

    async def page() -> httpx.Response:
        statements.clear()
        event.listen(async_engine.sync_engine, "before_cursor_execute", count)
        try:
            return await async_client.get(path, headers=headers)
        finally:
            event.remove(async_engine.sync_engine, "before_cursor_execute", count)

    empty = (await page()).json()["data"][0]
    one = len(statements)
    assert empty["current_risk"] is None
    assert empty["overdue_actions"] == 0
    assert empty["next_due_date"] is None
    assert empty["investigation_status"] is None

    today = local_today()

    async def action(days: int) -> str:
        result = await async_client.post(
            f"{path}/{case_id}/actions",
            headers=headers,
            json={
                "title": "Check",
                "owner_user_id": str(world.officer.id),
                "due_date": (today + timedelta(days=days)).isoformat(),
            },
        )
        assert result.status_code == 201
        return str(result.json()["id"])

    await _assess(async_client, world, case_id, "initial", 5, "A")
    done = await action(-5)
    single = (await page()).json()["data"][0]
    assert single["current_risk"] == {"index": "5A", "band": "intolerable"}
    assert single["overdue_actions"] == 1
    assert single["next_due_date"] == (today - timedelta(days=5)).isoformat()
    await async_client.post(
        f"{path}/{case_id}/actions/{done}/status",
        headers=headers,
        json={"status": "done"},
    )
    for days in (-2, -1, 0, 1):
        await action(days)
    await _assess(async_client, world, case_id, "residual", 3, "C")
    await _assess(async_client, world, case_id, "residual", 1, "E")
    await _assess(async_client, world, case_id, "initial", 4, "B")
    await _status(async_client, world, world.officer, case_id, status="assessing")
    waiver = await async_client.post(
        f"{path}/{case_id}/investigation/waiver",
        headers=world.h(world.manager),
        json={"reason": "Known fault"},
    )
    assert waiver.status_code == 200
    for _ in range(3):
        await _case(async_client, world)
    rows = (await page()).json()["data"]
    assert len(statements) == one
    assert len(rows) == 4
    assert rows[0]["current_risk"] is None
    assert rows[0]["overdue_actions"] == 0
    # The newest of either kind, also when it is one before measures.
    assert rows[-1]["current_risk"] == {"index": "4B", "band": "intolerable"}
    assert rows[-1]["overdue_actions"] == 2
    assert rows[-1]["next_due_date"] == (today - timedelta(days=2)).isoformat()
    assert rows[-1]["investigation_status"] == "not_needed"
    detail = await async_client.get(f"{path}/{case_id}", headers=headers)
    for field in (
        "current_risk",
        "overdue_actions",
        "next_due_date",
        "investigation_status",
    ):
        assert rows[-1][field] == detail.json()[field]
