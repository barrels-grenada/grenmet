"""Opening and closing an incident publish integration events (#2887 slice 2)."""

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.outbox import Outbox
from tests.incidents.test_incidents_routes import API, _report, _world

OPENED = "incidents.incident_opened"
CLOSED = "incidents.incident_closed"
REOPENED = "incidents.incident_reopened"


async def _published(db: AsyncSession, org_id: str, name: str) -> list[Outbox]:
    rows = await db.scalars(
        select(Outbox).where(
            Outbox.topic.like(f"event:%:{name}"),
            Outbox.organisation_id == org_id,
        )
    )
    return list(rows)


async def test_open_and_close_publish_once_each_with_no_free_text(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    incident = await _report(async_client, world, world.responder)
    path = f"{API}/incidents/{incident['id']}"
    assert await _published(db_async, world.org_id, OPENED) == []

    await async_client.post(f"{path}/open", headers=world.h(world.responder))
    [opened] = await _published(db_async, world.org_id, OPENED)
    assert opened.payload["data"] == {
        "incident_id": incident["id"],
        "reference": incident["reference"],
        "title": "Fuel spill at stand 3",
        "severity": "warning",
    }

    closed = await async_client.post(f"{path}/close", headers=world.h(world.manager))
    assert closed.status_code == 200, closed.text
    assert len(await _published(db_async, world.org_id, CLOSED)) == 1
    assert len(await _published(db_async, world.org_id, OPENED)) == 1


async def test_an_exercise_publishes_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    incident = await _report(async_client, world, world.responder, exercise=True)
    await async_client.post(
        f"{API}/incidents/{incident['id']}/open", headers=world.h(world.responder)
    )
    assert await _published(db_async, world.org_id, OPENED) == []


async def test_reopen_publishes_and_a_second_close_is_a_new_event(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    incident = await _report(async_client, world, world.responder)
    path = f"{API}/incidents/{incident['id']}"
    await async_client.post(f"{path}/open", headers=world.h(world.responder))
    await async_client.post(f"{path}/close", headers=world.h(world.manager))
    assert await _published(db_async, world.org_id, REOPENED) == []

    reopened = await async_client.post(
        f"{path}/reopen",
        json={"reason": "Leak resumed"},
        headers=world.h(world.manager),
    )
    assert reopened.status_code == 200, reopened.text
    [event] = await _published(db_async, world.org_id, REOPENED)
    assert event.payload["data"]["incident_id"] == incident["id"]
    assert "Leak resumed" not in str(event.payload)

    await async_client.post(f"{path}/close", headers=world.h(world.manager))
    assert len(await _published(db_async, world.org_id, CLOSED)) == 2
