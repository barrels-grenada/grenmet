"""A fault through the real work order module, from opening to completion.

Nothing here is made by hand: the request, the answers and their delivery are those of
the two modules and the outbox."""

import json
from datetime import timedelta
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import select

from src import integration_events, outbox
from src.auth.models import User
from src.organisations import service
from src.organisations.models import Membership
from src.outbox import Outbox
from src.utils.datetime import utc_now
from src.workorders import outbox_handlers  # noqa: F401  (registers the topic)
from tests.organisations.support import headers_for

from .support import World, phone

ORDERS = "/api/v1/workorders/org/orders"


class Workshop:
    """Two managers of work orders: the owner opens and closes, the driver repairs."""

    def __init__(self, w: World) -> None:
        self.w = w

    async def open(self) -> None:
        await service.set_app_enabled(
            self.w.db, organisation_id=self.w.org, app_key="workorders", enabled=True
        )
        await self.w.db.commit()
        for user in (self.w.driver, self.w.manager):
            member = await self.w.db.scalar(
                select(Membership.id).where(
                    Membership.organisation_id == self.w.org,
                    Membership.user_id == user.id,
                )
            )
            granted = await self.w.client.post(
                f"/api/v1/organisations/org/members/{member}/grants",
                headers=headers_for(self.w.owner, self.w.org),
                json={"role_key": "workorders-manager"},
            )
            assert granted.status_code == 201, granted.text

    async def deliver(self) -> None:
        """The request goes out, then its answer comes back."""
        for _ in range(3):
            await outbox.drain(self.w.db)
            await self.w.db.commit()

    async def order(self) -> dict[str, Any]:
        listed = await self.w.client.get(
            ORDERS, headers=headers_for(self.w.manager, self.w.org)
        )
        assert listed.status_code == 200, listed.text
        row: dict[str, Any] = listed.json()["data"][0]
        return row

    async def step(self, name: str, by: User, **body: object) -> dict[str, Any]:
        order = await self.order()
        headers = headers_for(by, self.w.org) | {"Idempotency-Key": _request_key()}
        url = f"{ORDERS}/{order['id']}"
        method = "PATCH" if name == "assign" else "POST"
        done = await self.w.client.request(
            method,
            url if name == "assign" else f"{url}/{name}",
            headers=headers,
            json={"version": order["version"], **body},
        )
        assert done.status_code == 200, done.text
        row: dict[str, Any] = done.json()
        return row

    async def repair(self, by: User) -> dict[str, Any]:
        await self.step("assign", self.w.manager, assigned_to=str(by.id))
        await self.step("start", by)
        return await self.step("complete", by)


def _request_key() -> str:
    return str(uuid4())


async def fault(w: World) -> dict[str, Any]:
    row: dict[str, Any] = (await w.call("/defects"))["data"][0]
    return row


@pytest.fixture
async def shop(w: World) -> Workshop:
    integration_events.install()
    workshop = Workshop(w)
    await workshop.open()
    await w.grant(w.driver, "manager")
    return workshop


async def test_a_fault_from_report_to_release(w: World, shop: Workshop) -> None:
    path = await w.vehicle()
    await w.call(path + "/defects", phone(safety=True, note="Brakes"), code=201)
    await shop.deliver()
    opened, order = await fault(w), await shop.order()
    assert opened["work_order_status"] == "open"
    assert opened["work_order_number"] == order["number"]
    assert (order["title"], order["place"]) == ("Vehicle 3: Defect", "Depot")
    assert order["priority"] == "urgent"

    finished = await shop.repair(w.driver)
    await shop.deliver()
    done = await fault(w)
    assert done["work_order_status"] == "done"
    assert done["work_order_repaired_by"] == str(w.driver.id)
    assert done["work_order_repaired_at"] == finished["completed_at"]
    # The order says what the workshop did; the fault is decided here.
    assert done["status"] == "open"
    await w.call(f"/defects/{done['id']}/repair", {"note": "New pads"})
    for person in (w.owner, w.driver):
        await w.call(path + "/release", await w.release(path), by=person, code=409)
    await w.call(path + "/release", await w.release(path), by=w.manager)
    assert (await w.call(path))["status"] == "in_service"


async def test_no_release_while_the_news_of_the_repair_waits(
    w: World, shop: Workshop
) -> None:
    path = await w.vehicle()
    await w.call(path + "/defects", phone(safety=True, note="Brakes"), code=201)
    await shop.deliver()
    row = await fault(w)
    await shop.repair(w.driver)
    await w.call(f"/defects/{row['id']}/repair", {"note": "New pads"})
    # Completed, and not heard here yet: nobody is told apart from the repairer.
    for person in (w.driver, w.manager):
        refused = await w.call(
            path + "/release", await w.release(path), by=person, code=409
        )
        assert "not finished yet" in refused["detail"]
    await shop.deliver()
    refused = await w.call(
        path + "/release", await w.release(path), by=w.driver, code=409
    )
    assert "You repaired this vehicle" in refused["detail"]
    await w.call(path + "/release", await w.release(path), by=w.manager)


async def test_the_repair_date_is_right_in_whatever_order_messages_arrive(
    w: World, shop: Workshop
) -> None:
    path = await w.vehicle()
    await w.call(path + "/defects", phone(safety=True, note="Brakes"), code=201)
    await shop.deliver()
    finished = await shop.repair(w.driver)
    await shop.step("close", w.manager)
    # Only the last message arrives now; "completed" is kept back for an hour.
    waiting = (
        await w.db.scalars(
            select(Outbox)
            .where(Outbox.status == "pending")
            .execution_options(populate_existing=True)
        )
    ).all()
    late = [
        row for row in waiting if '"status": "closed"' not in json.dumps(row.payload)
    ]
    assert len(late) < len(waiting)
    for row in late:
        row.next_attempt_at = utc_now() + timedelta(hours=1)
    await w.db.commit()
    await shop.deliver()
    closed = await fault(w)
    assert closed["work_order_status"] == "closed"
    assert closed["work_order_repaired_at"] == finished["completed_at"]
    for row in late:
        row.next_attempt_at = utc_now()
    await w.db.commit()
    await shop.deliver()
    assert await fault(w) == closed
    await w.call(f"/defects/{closed['id']}/repair", {"note": "New pads"})
    await w.call(path + "/release", await w.release(path), by=w.driver, code=409)
    await w.call(path + "/release", await w.release(path), by=w.manager)
