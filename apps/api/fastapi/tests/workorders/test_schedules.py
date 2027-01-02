"""Maintenance setup through the same organisation routes used by staff."""

import asyncio
from datetime import UTC, date, datetime
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import idempotency
from src.utils import timezones
from src.workorders import schedules
from src.workorders.models import WorkOrder
from tests.workorders.test_routes import API, ASSET, TEMPLATE, World, create, world

pytestmark = pytest.mark.asyncio
URL = f"{API}/schedules"
PERIOD = {"first_due": "2028-01-31", "unit": "months", "every": 1}


async def setup_schedule(client: httpx.AsyncClient, w: World) -> dict[str, Any]:
    template = await create(client, w, "templates", **TEMPLATE)
    return await create(
        client, w, "schedules", template_id=template["id"], place="Hall", **PERIOD
    )


async def test_open_filter_page_and_end(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    asset = await create(async_client, w, "assets", **ASSET)
    template = await create(async_client, w, "templates", **TEMPLATE)
    spec = dict(PERIOD, asset_id=asset["id"], template_id=template["id"])
    a, b, paused, ended = [
        await create(async_client, w, "schedules", **spec) for _ in range(4)
    ]
    early = await create(
        async_client, w, "schedules", **dict(spec, first_due="2027-12-15")
    )
    await setup_schedule(async_client, w)
    read = w.headers(w.officer)
    assert (await async_client.get(f"{URL}/{a['id']}", headers=read)).json() == a
    for row, change in [(paused, {"active": False}), (ended, {"ended": True})]:
        result = await async_client.patch(
            f"{URL}/{row['id']}", headers=w.headers(), json=change
        )
        assert result.status_code == 200, result.text
    ids = [early["id"], *sorted([a["id"], b["id"]])]
    for page, expected in enumerate(ids, 1):
        params = {"asset_id": asset["id"], "active": True, "page": page, "size": 1}
        result = await async_client.get(URL, headers=read, params=params)
        data = result.json()
        assert data["count"] == data["total_pages"] == 3
        assert [s["id"] for s in data["data"]] == [expected]
    data = (await async_client.get(URL, headers=read, params={"active": False})).json()
    assert data["count"] == 1
    assert data["data"][0]["id"] == paused["id"]
    assert (
        await async_client.get(URL, headers=read, params={"asset_id": asset["id"]})
    ).json()["count"] == 5
    assert (
        await async_client.get(URL, headers=read, params={"asset_id": "a\x00"})
    ).status_code == 422


async def test_scope_and_permissions(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w, other = await world(db_async, async_client), await world(db_async, async_client)
    row = await setup_schedule(async_client, w)
    url = f"{URL}/{row['id']}"
    foreign = await create(async_client, other, "assets", **ASSET)
    template = await create(async_client, other, "templates", **TEMPLATE)
    assert (await async_client.get(url, headers=other.headers())).status_code == 404
    assert (
        await async_client.get(url, headers=w.headers(w.reporter))
    ).status_code == 403
    for change in [{"active": False}, {"ended": True}, {"every": 2}]:
        assert (
            await async_client.patch(url, headers=w.headers(w.officer), json=change)
        ).status_code == 403
        assert (
            await async_client.patch(url, headers=other.headers(), json=change)
        ).status_code == 404
    for change in [{"asset_id": foreign["id"]}, {"template_id": template["id"]}]:
        assert (
            await async_client.patch(url, headers=w.headers(), json=change)
        ).status_code == 404
    assert (
        await async_client.get(
            URL, headers=w.headers(), params={"asset_id": foreign["id"]}
        )
    ).json()["count"] == 0
    for invalid in [
        {},
        {"version": 1},
        {"every": 0},
        {"every": 1001},
        {"first_due": None},
        {"unit": "hours"},
        {"template_id": None},
        {"ended": False},
        {"ended": True, "active": True},
        {"ended": True, "place": "Room"},
    ]:
        assert (
            await async_client.patch(url, headers=w.headers(), json=invalid)
        ).status_code == 422
    assert (await async_client.get(url, headers=w.headers())).json() == row


async def test_two_editors_with_one_version_and_legacy_requests(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    asset = await create(async_client, w, "assets", **ASSET)
    schedule = await setup_schedule(async_client, w)
    for kind, row in [("assets", asset), ("schedules", schedule)]:
        url = f"{API}/{kind}/{row['id']}"
        assert row["version"] == 1
        first, second = await asyncio.gather(
            *(
                async_client.patch(
                    url, headers=w.headers(user), json={"place": place, "version": 1}
                )
                for user, place in [(w.owner, "Hall A"), (w.manager, "Hall B")]
            )
        )
        assert sorted([first.status_code, second.status_code]) == [200, 409]
        current = (await async_client.get(url, headers=w.headers())).json()
        assert current == (first if first.status_code == 200 else second).json()
        assert current["version"] == 2
        legacy = await async_client.patch(
            url, headers=w.headers(), json={"place": "Hall C"}
        )
        assert legacy.json()["version"] == 3
        refused = await async_client.patch(
            url, headers=w.headers(w.officer), json={"place": "Hall D"}
        )
        assert refused.status_code == 403


async def test_no_op_patches_keep_the_version(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    headers = w.headers()
    asset = await create(async_client, w, "assets", **ASSET)
    schedule = await setup_schedule(async_client, w)
    same_schedule = {
        field: schedule[field]
        for field in ("asset_id", "template_id", "active", "place", *PERIOD)
    }
    same_asset = {
        field: asset[field] for field in ("name", "kind", "place", "note", "in_service")
    }
    cases: list[tuple[str, dict[str, Any], list[dict[str, Any]]]] = [
        ("assets", asset, [{}, {"version": 1}, {**same_asset, "version": 1}]),
        ("schedules", schedule, [{**same_schedule, "version": 1}]),
    ]
    for kind, row, bodies in cases:
        url = f"{API}/{kind}/{row['id']}"
        for body in bodies:
            result = await async_client.patch(url, headers=headers, json=body)
            assert result.status_code == 200, result.text
            assert result.json() == row
        edit = await async_client.patch(
            url, headers=headers, json={"place": "Another room", "version": 1}
        )
        assert edit.status_code == 200, edit.text
        assert edit.json()["version"] == 2
        stale = await async_client.patch(
            url, headers=headers, json={"place": "Another room", "version": 1}
        )
        assert stale.status_code == 409

    url = f"{URL}/{schedule['id']}"
    for change in ({"active": False}, {"ended": True}):
        result = await async_client.patch(url, headers=headers, json=change)
        assert result.status_code == 200, result.text
        current = result.json()
        repeat = await async_client.patch(
            url, headers=headers, json={**change, "version": current["version"]}
        )
        assert repeat.status_code == 200, repeat.text
        assert repeat.json() == current


async def test_calendar_at_grenada_midnight_and_after_issuing(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    w = await world(db_async, async_client)
    row = await setup_schedule(async_client, w)
    url = f"{URL}/{row['id']}"
    now = datetime(2028, 3, 1, 3, 59, 59, tzinfo=UTC)
    monkeypatch.setattr(timezones, "utc_now", lambda: now)

    async def change(**fields: Any) -> dict[str, Any]:
        result = await async_client.patch(url, headers=w.headers(), json=fields)
        assert result.status_code == 200, result.text
        data: dict[str, Any] = result.json()
        return data

    assert (await change(first_due="2024-01-31"))["next_due"] == "2028-02-29"
    now = datetime(2028, 3, 1, 4, tzinfo=UTC)
    assert (await change(first_due="2025-01-31"))["next_due"] == "2028-03-31"
    now = datetime(2028, 3, 31, 12, tzinfo=UTC)
    assert await schedules.generate_due(db_async, today=timezones.local_today()) == 1
    await db_async.commit()
    stale = await async_client.patch(
        url, headers=w.headers(), json={"version": 3, "active": False}
    )
    assert stale.status_code == 409
    assert (await change(version=4, every=2))["next_due"] == "2028-05-31"
    assert (await change(unit="days", every=1))["next_due"] == "2028-04-01"
    assert await schedules.generate_due(db_async, today=timezones.local_today()) == 0
    await db_async.commit()
    assert (await change(first_due="2030-12-31"))["next_due"] == "2030-12-31"


async def test_edit_while_paused_preserves_orders_and_end_is_final(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    w = await world(db_async, async_client)
    row = await setup_schedule(async_client, w)
    headers = w.headers()
    url = f"{URL}/{row['id']}"
    asset = await create(async_client, w, "assets", **ASSET)
    template = await create(
        async_client,
        w,
        "templates",
        title="Test switch",
        description="Use dial",
        checks=[{"label": "Dial"}],
    )
    monkeypatch.setattr(
        timezones, "utc_now", lambda: datetime(2028, 2, 15, 12, tzinfo=UTC)
    )

    async def run(day: date) -> int:
        count = await schedules.generate_due(db_async, today=day)
        await db_async.commit()
        return count

    assert await run(date(2028, 1, 31)) == 1
    paused = await async_client.patch(url, headers=headers, json={"active": False})
    assert paused.json()["next_due"] == "2028-02-29"
    edit = await async_client.patch(
        url,
        headers=headers,
        json={"asset_id": asset["id"], "template_id": template["id"], "every": 2},
    )
    assert edit.json()["next_due"] == "2028-03-31"
    assert edit.json()["place"] == asset["place"]
    assert not edit.json()["active"]
    day = date(2028, 8, 1)
    assert await run(day) == 0
    resume = await async_client.patch(
        url, headers=headers, json={"active": True, "every": 2}
    )
    assert resume.json()["next_due"] == "2028-03-31"
    assert await schedules.generate_due(db_async, today=day) == 1
    await db_async.rollback()
    assert (await async_client.get(url, headers=headers)).json() == resume.json()
    assert await run(day) == 1
    assert await run(day) == 0
    detached = await async_client.patch(url, headers=headers, json={"asset_id": None})
    assert detached.json()["asset_id"] is None
    assert detached.json()["place"] == asset["place"]
    ended = await async_client.patch(url, headers=headers, json={"ended": True})
    assert ended.json()["ended"]
    assert not ended.json()["active"]
    assert ended.json()["next_due"] == "2028-09-30"
    for change in [{"active": True}, {"first_due": "2029-01-01"}]:
        assert (
            await async_client.patch(url, headers=headers, json=change)
        ).status_code == 409
    assert await run(date(2030, 1, 1)) == 0
    assert (await async_client.get(url, headers=headers)).json() == ended.json()
    orders = list(
        await db_async.scalars(
            select(WorkOrder)
            .where(WorkOrder.schedule_id == row["id"])
            .order_by(WorkOrder.scheduled_for)
        )
    )
    assert [o.scheduled_for for o in orders] == [date(2028, 1, 31), date(2028, 3, 31)]
    assert [o.title for o in orders] == [TEMPLATE["title"], template["title"]]
    assert [o.asset_id for o in orders] == [None, asset["id"]]
    assert [o.place for o in orders] == ["Hall", asset["place"]]
    for order, expected in zip(orders, [TEMPLATE, template], strict=True):
        detail = (
            await async_client.get(f"{API}/orders/{order.id}", headers=headers)
        ).json()
        assert detail["checks"][0]["label"] == expected["checks"][0]["label"]


async def test_retired_asset_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    row = await setup_schedule(async_client, w)
    asset = await create(async_client, w, "assets", **ASSET, in_service=False)
    url = f"{URL}/{row['id']}"
    response = await async_client.patch(
        url, headers=w.headers(), json={"asset_id": asset["id"]}
    )
    assert response.status_code == 409
    assert (await async_client.get(url, headers=w.headers())).json() == row


async def test_setup_retries_scope_conflicts_and_old_callers(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    template = await create(async_client, w, "templates", **TEMPLATE)
    key = {"Idempotency-Key": "same-key"}
    headers = w.headers() | key
    spec = dict(PERIOD, template_id=template["id"], place="Hall")
    cases: list[tuple[str, dict[str, Any], dict[str, Any]]] = [
        ("assets", ASSET, {"code": "L9"}),
        ("schedules", spec, {"every": 3}),
        ("templates", TEMPLATE, {"title": "New"}),
    ]
    for kind, body, change in cases:
        url = f"{API}/{kind}"
        pair = await asyncio.gather(
            *(async_client.post(url, headers=headers, json=body) for _ in range(2))
        )
        assert [r.status_code for r in pair] == [201, 201]
        assert pair[0].json() == pair[1].json()
        assert sum(r.headers.get("Idempotency-Replayed") == "true" for r in pair) == 1
        conflict = await async_client.post(
            url, headers=headers, json={**body, **change}
        )
        assert conflict.status_code == 409
        refused = await async_client.post(
            url, headers=w.headers(w.officer) | key, json=body
        )
        assert refused.status_code == 403
        legacy = await async_client.post(
            url, headers=w.headers(), json={**body, **change}
        )
        assert legacy.status_code == 201
        assert legacy.json()["id"] != pair[0].json()["id"]
        if kind != "templates":
            edit = await async_client.patch(
                f"{url}/{pair[0].json()['id']}",
                headers=w.headers(),
                json={"place": "Hall B"},
            )
            replay = await async_client.post(url, headers=headers, json=body)
            assert replay.json() == edit.json()
            assert replay.json()["version"] == 2
    stored = list(
        await db_async.scalars(
            select(idempotency.IdempotencyKey.response).where(
                idempotency.IdempotencyKey.key == "same-key"
            )
        )
    )
    assert len(stored) == 3
    assert all(set(item) == {"id"} for item in stored)
    other = await world(db_async, async_client)
    for identity in [w.headers(w.owner), other.headers()]:
        separate = await async_client.post(
            f"{API}/templates", headers=identity | key, json=TEMPLATE
        )
        assert separate.status_code == 201
        assert "Idempotency-Replayed" not in separate.headers
