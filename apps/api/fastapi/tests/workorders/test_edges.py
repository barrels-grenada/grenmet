"""Races, bad input and the message contract with the modules that open orders."""

import asyncio
import uuid
from datetime import date
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.auth import service as auth_service
from src.auth.models import User
from src.database import async_session_factory
from src.workorders import schedules
from src.workorders.models import WorkOrder
from tests.utils.lock_waits import wait_until_blocked
from tests.workorders.conftest import TOPIC
from tests.workorders.test_routes import (
    API,
    ASSET,
    ORDER,
    TEMPLATE,
    create,
    post,
    world,
)

pytestmark = pytest.mark.asyncio
NUL = "\x00"


async def _open(db: AsyncSession, org: str, **changes: Any) -> str:
    source_id = uuid.uuid4().hex
    await outbox.enqueue(
        db,
        topic="workorders.open",
        organisation_id=org,
        dedupe_key=source_id,
        payload={
            "organisation_id": org,
            "source_kind": "inspections.finding",
            "source_id": source_id,
            "title": "Cracked sign",
            "description": "",
            "place": "Stand 7",
            "priority": "urgent",
            **changes,
        },
    )
    await db.commit()
    await outbox.drain(db, only_topics=["workorders.open"])
    return source_id


@pytest.mark.parametrize(
    "change", [{"place": None}, {"place": ""}, {"severity": "critical"}]
)
async def test_a_sender_may_leave_out_the_place_or_add_a_field(
    async_client: httpx.AsyncClient, db_async: AsyncSession, change: dict[str, Any]
) -> None:
    """A finding may have no place, and a sender may be deployed before this module."""
    w = await world(db_async, async_client)
    source_id = await _open(db_async, w.org, **change)
    page = await async_client.get(f"{API}/orders", headers=w.headers())
    assert page.status_code == 200, page.text
    [order] = page.json()["data"]
    assert order["source_id"] == source_id
    assert order["place"]


async def test_setup_lists_show_one_organisation_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    a, b = await world(db_async, async_client), await world(db_async, async_client)
    asset = await create(async_client, a, "assets", **ASSET)
    template = await create(async_client, a, "templates", **TEMPLATE)
    period = {"every": 2, "unit": "weeks", "first_due": "2028-01-31"}
    schedule = await create(
        async_client,
        a,
        "schedules",
        template_id=template["id"],
        asset_id=asset["id"],
        **period,
    )
    for path, row in (
        ("assets", asset),
        ("templates", template),
        ("schedules", schedule),
    ):
        url = f"{API}/{path}"
        own = await async_client.get(url, headers=a.headers(a.officer))
        assert [r["id"] for r in own.json()["data"]] == [row["id"]]
        foreign = (await async_client.get(url, headers=b.headers())).json()
        assert (foreign["count"], foreign["data"]) == (0, [])
        refused = await async_client.get(url, headers=a.headers(a.reporter))
        assert refused.status_code == 403
    theirs = await create(async_client, b, "templates", **TEMPLATE)
    for reference in (
        {"template_id": template["id"]},
        {"template_id": theirs["id"], "asset_id": asset["id"]},
    ):
        res = await post(
            async_client,
            f"{API}/schedules",
            headers=b.headers(),
            json={"place": "Stand 3", **period, **reference},
        )
        assert res.status_code == 404


async def test_two_status_changes_at_once_keep_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    order = await create(async_client, w, "orders", **ORDER)
    url = f"{API}/orders/{order['id']}"
    results = await asyncio.gather(
        async_client.patch(
            url, headers=w.headers(), json={"version": 1, "team": "Electrical"}
        ),
        post(
            async_client,
            f"{url}/cancel",
            headers=w.headers(),
            json={"version": 1, "reason": "Twice"},
        ),
    )
    assert sorted(r.status_code for r in results) == [200, 409]


async def test_reports_at_once_get_their_own_numbers(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    results = await asyncio.gather(
        *(
            post(async_client, f"{API}/orders", headers=w.headers(), json=ORDER)
            for _ in range(4)
        )
    )
    assert {r.status_code for r in results} == {201}
    numbers = sorted(r.json()["number"][-4:] for r in results)
    assert numbers == ["0001", "0002", "0003", "0004"]


async def test_the_job_running_twice_at_once_opens_one_order(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    template = await create(async_client, w, "templates", **TEMPLATE)
    await create(
        async_client,
        w,
        "schedules",
        template_id=template["id"],
        place="Stand 3",
        every=1,
        unit="months",
        first_due="2028-01-31",
    )

    async def run() -> None:
        async with async_session_factory() as session:
            await schedules.generate_due(session, today=date(2028, 2, 29))
            await session.commit()

    await asyncio.gather(run(), run())
    orders = await db_async.scalars(
        select(WorkOrder).where(WorkOrder.organisation_id == w.org)
    )
    assert [o.scheduled_for for o in orders] == [date(2028, 1, 31)]


async def test_an_assignment_can_be_corrected_and_the_source_hears_who_has_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    source_id = await _open(db_async, w.org)
    order_id = await db_async.scalar(
        select(WorkOrder.id).where(WorkOrder.source_id == source_id)
    )
    url = f"{API}/orders/{order_id}"
    first = await async_client.patch(
        url, headers=w.headers(), json={"version": 1, "team": "Electrical"}
    )
    assert first.status_code == 200, first.text
    second = await async_client.patch(
        url, headers=w.headers(), json={"version": 2, "assigned_to": str(w.officer.id)}
    )
    assert second.status_code == 200, second.text
    assert second.json()["team"] is None
    assert second.json()["assigned_to"] == str(w.officer.id)
    sent = await db_async.scalars(
        select(outbox.Outbox)
        .where(
            outbox.Outbox.organisation_id == w.org,
            outbox.Outbox.topic == TOPIC,
        )
        .order_by(outbox.Outbox.payload["data"]["version"].as_integer())
    )
    assert [
        (m.payload["data"]["status"], m.payload["data"]["assigned_to"]) for m in sent
    ] == [("open", None), ("assigned", None), ("assigned", str(w.officer.id))]


async def test_assignment_waits_for_a_pending_assignee_deletion(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    w = await world(db_async, async_client)
    opened = await create(async_client, w, "orders", **ORDER)
    url = f"{API}/orders/{opened['id']}"
    deleting, finish = asyncio.Event(), asyncio.Event()
    async with async_session_factory() as other:
        user = await other.get_one(User, w.officer.id)
        commit = other.commit

        async def hold_deletion() -> None:
            deleting.set()
            await finish.wait()
            await commit()

        monkeypatch.setattr(other, "commit", hold_deletion)
        async with asyncio.TaskGroup() as tasks:
            tasks.create_task(auth_service.delete_user(session=other, user=user))
            try:
                await asyncio.wait_for(deleting.wait(), timeout=10)
                assign = tasks.create_task(
                    async_client.patch(
                        url,
                        headers=w.headers(),
                        json={
                            "version": opened["version"],
                            "assigned_to": str(w.officer.id),
                        },
                    )
                )
                await wait_until_blocked()
            finally:
                finish.set()
    assert assign.result().status_code == 404, assign.result().text
    assert (await async_client.get(url, headers=w.headers())).json()[
        "assigned_to"
    ] is None


async def test_a_closed_order_refuses_every_write_but_reopening(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    order = await create(
        async_client, w, "orders", **ORDER, due_at="2027-01-05T08:00:00-04:00"
    )
    assert order["due_at"] == "2027-01-05T12:00:00Z"
    url = f"{API}/orders/{order['id']}"
    assigned = await async_client.patch(
        url, headers=w.headers(), json={"version": 1, "team": "Electrical"}
    )
    assert assigned.status_code == 200, assigned.text
    for version, action, user in (
        (2, "start", w.officer),
        (3, "complete", w.officer),
        (4, "close", w.manager),
    ):
        res = await post(
            async_client,
            f"{url}/{action}",
            headers=w.headers(user),
            json={"version": version},
        )
        assert res.status_code == 200, res.text
    for path, body in (
        ("start", {"version": 5}),
        ("pause", {"version": 5, "reason": "Rain"}),
        ("complete", {"version": 5}),
        ("close", {"version": 5}),
        ("resume", {"version": 5, "reason": "Loose"}),
        ("cancel", {"version": 5, "reason": "Twice"}),
        ("comments", {"text": "Late remark"}),
        ("lines", {"minutes": 5}),
        ("attachments", {"file_id": str(uuid.uuid4())}),
    ):
        res = await post(async_client, f"{url}/{path}", headers=w.headers(), json=body)
        assert res.status_code == 409, path
    reassigned = await async_client.patch(
        url, headers=w.headers(), json={"version": 5, "team": "Civil"}
    )
    assert reassigned.status_code == 409


@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("orders", {**ORDER, "description": f"a{NUL}"}),
        ("assets", {**ASSET, "note": f"a{NUL}"}),
        ("templates", {**TEMPLATE, "checks": [{"label": f"a{NUL}"}]}),
    ],
)
async def test_a_nul_character_in_a_body_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    path: str,
    body: dict[str, Any],
) -> None:
    """PostgreSQL cannot store it, so without the check it is a 500."""
    w = await world(db_async, async_client)
    res = await post(async_client, f"{API}/{path}", headers=w.headers(), json=body)
    assert res.status_code == 422, res.text


@pytest.mark.parametrize(
    ("path", "expected"),
    [
        ("orders?q=a%00", 422),
        ("orders?number=%00", 422),
        ("orders?asset_id=%00", 422),
        ("assets?q=a%00", 422),
        ("orders/a%00", 404),
        ("assets/a%00", 404),
        ("assets/by-code/a%00", 404),
    ],
)
async def test_a_nul_character_in_an_address_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str, expected: int
) -> None:
    w = await world(db_async, async_client)
    res = await async_client.get(f"{API}/{path}", headers=w.headers())
    assert res.status_code == expected, res.text
