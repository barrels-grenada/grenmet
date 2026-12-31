import uuid
from datetime import date

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.organisations import service as organisations
from src.workorders import outbox_handlers, schedules
from src.workorders.models import WorkOrder, WorkOrderSchedule
from tests.workorders.conftest import TOPIC
from tests.workorders.test_routes import API, ASSET, ORDER, TEMPLATE, create, world

pytestmark = pytest.mark.asyncio


async def test_three_missed_periods_create_one_checklist_even_on_retry(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    w = await world(db_async, async_client)
    template = await create(async_client, w, "templates", **TEMPLATE)
    asset = await create(async_client, w, "assets", **ASSET)
    schedule = await create(
        async_client,
        w,
        "schedules",
        template_id=template["id"],
        asset_id=asset["id"],
        every=1,
        unit="months",
        first_due="2028-01-31",
    )
    for _ in range(2):
        await schedules.generate_due(db_async, today=date(2028, 3, 31))
        await db_async.commit()
    row = await db_async.get(WorkOrderSchedule, schedule["id"])
    assert row is not None
    assert row.next_due == date(2028, 4, 30)
    orders = (
        await db_async.scalars(
            select(WorkOrder).where(WorkOrder.organisation_id == w.org)
        )
    ).all()
    [order] = orders
    assert order.asset_id == asset["id"]
    detail = await async_client.get(f"{API}/orders/{order.id}", headers=w.headers())
    assert detail.json()["checks"][0]["required"]
    assert detail.json()["place"] == ASSET["place"]


async def test_open_delivery_and_status_feedback(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    w = await world(db_async, async_client)
    assert outbox_handlers.open_order is not None
    payload = {
        **ORDER,
        "description": "Flickering",
        "priority": "high",
        "organisation_id": w.org,
        "source_kind": "inspections.finding",
        "source_id": uuid.uuid4().hex,
    }
    for _ in range(2):
        await outbox.enqueue(
            db_async,
            topic="workorders.open",
            organisation_id=w.org,
            payload=payload,
            dedupe_key=uuid.uuid4().hex,
        )
    await db_async.commit()
    await outbox.drain(db_async, only_topics=["workorders.open"])
    [order] = (
        await db_async.scalars(
            select(WorkOrder).where(WorkOrder.organisation_id == w.org)
        )
    ).all()
    assert order.requested_by is None
    result = await async_client.patch(
        f"{API}/orders/{order.id}",
        headers=w.headers(),
        json={"version": 1, "team": "Electrical"},
    )
    assert result.status_code == 200
    opened, event = (
        await db_async.scalars(
            select(outbox.Outbox)
            .where(
                outbox.Outbox.organisation_id == w.org,
                outbox.Outbox.topic == TOPIC,
            )
            .order_by(outbox.Outbox.payload["data"]["version"].as_integer())
        )
    ).all()
    shared = {
        "organisation_id": w.org,
        "source_kind": payload["source_kind"],
        "source_id": payload["source_id"],
        "request_id": None,
        "order_id": order.id,
        "order_number": order.number,
        "reason": None,
        "repaired_by": None,
        "assigned_to": None,
        "repaired_at": None,
        "completions": [],
    }
    assert opened.payload["data"] == {
        **shared,
        "status": "open",
        "version": 1,
        "team": None,
    }
    assert event.payload["data"] == {
        **shared,
        "status": "assigned",
        "version": 2,
        "team": "Electrical",
    }


async def test_wrong_tenant_or_disabled_module_creates_nothing(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    w = await world(db_async, async_client)
    other = await world(db_async, async_client)
    for org_id, expected in ((other.org, "dead"), (w.org, "done")):
        if org_id == w.org:
            await organisations.set_app_enabled(
                db_async, organisation_id=w.org, app_key="workorders", enabled=False
            )
        key = uuid.uuid4().hex
        await outbox.enqueue(
            db_async,
            topic="workorders.open",
            organisation_id=w.org,
            dedupe_key=key,
            payload={
                **ORDER,
                "source_kind": "inspections.finding",
                "source_id": key,
                "organisation_id": org_id,
                "description": "Fault",
                "priority": "urgent",
            },
        )
        await db_async.commit()
        await outbox.drain(db_async, only_topics=["workorders.open"])
        assert (
            await db_async.scalar(
                select(outbox.Outbox.status).where(outbox.Outbox.dedupe_key == key)
            )
            == expected
        )
        assert (
            await db_async.scalar(
                select(WorkOrder.id).where(WorkOrder.source_id == key)
            )
            is None
        )


async def test_paused_disabled_and_retired_schedules_do_not_run(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    w = await world(db_async, async_client)
    template = await create(async_client, w, "templates", **TEMPLATE)
    asset = await create(async_client, w, "assets", **ASSET)
    spec = {
        "template_id": template["id"],
        "every": 1,
        "unit": "weeks",
        "first_due": "2028-02-29",
    }
    place = await create(async_client, w, "schedules", **spec, place="Stand 3")
    await create(async_client, w, "schedules", **spec, asset_id=asset["id"])
    url = f"{API}/schedules/{place['id']}"
    assert (
        await async_client.patch(url, headers=w.headers(), json={"active": False})
    ).status_code == 200
    retired = await async_client.patch(
        f"{API}/assets/{asset['id']}", headers=w.headers(), json={"in_service": False}
    )
    assert retired.status_code == 200
    today = date(2028, 3, 15)
    await schedules.generate_due(db_async, today=today)
    await db_async.commit()
    assert (
        await async_client.patch(url, headers=w.headers(), json={"active": True})
    ).status_code == 200
    await organisations.set_app_enabled(
        db_async, organisation_id=w.org, app_key="workorders", enabled=False
    )
    await db_async.commit()
    await schedules.generate_due(db_async, today=today)
    await db_async.commit()
    query = select(WorkOrder).where(WorkOrder.organisation_id == w.org)
    assert await db_async.scalar(query) is None
    await organisations.set_app_enabled(
        db_async, organisation_id=w.org, app_key="workorders", enabled=True
    )
    await db_async.commit()
    await schedules.generate_due(db_async, today=today)
    await db_async.commit()
    [order] = (await db_async.scalars(query)).all()
    assert order.place == "Stand 3"
    assert order.scheduled_for == date(2028, 2, 29)
    assert order.due_at is not None
    assert order.due_at.isoformat() == "2028-03-01T03:59:59"


async def test_same_source_id_is_independent_by_kind_and_organisation(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    a, b = await world(db_async, async_client), await world(db_async, async_client)
    source_id = uuid.uuid4().hex
    sources = [
        (a.org, "inspections.finding"),
        (b.org, "inspections.finding"),
        (a.org, "incidents.incident"),
    ]
    for org, kind in sources:
        await outbox.enqueue(
            db_async,
            topic="workorders.open",
            organisation_id=org,
            dedupe_key=uuid.uuid4().hex,
            payload={
                **ORDER,
                "description": "Replace lamp",
                "priority": "normal",
                "source_id": source_id,
                "source_kind": kind,
                "organisation_id": org,
            },
        )
    await db_async.commit()
    await outbox.drain(db_async, only_topics=["workorders.open"])
    orders = await db_async.scalars(
        select(WorkOrder).where(WorkOrder.source_id == source_id)
    )
    assert {(order.organisation_id, order.source_kind) for order in orders} == set(
        sources
    )
