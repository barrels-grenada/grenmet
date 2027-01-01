"""A fault through the real work order module, from opening to completion.

Nothing here is made by hand: the request, the answers and their delivery are those of
the two modules and the outbox."""

import asyncio
import json
from datetime import timedelta
from importlib import import_module
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import select, update

from src import integration_events, outbox
from src.auth.models import User
from src.database import async_session_factory
from src.organisations import service
from src.organisations.models import Membership
from src.outbox import Outbox
from src.utils.datetime import utc_now
from src.workorders import schemas
from src.workorders import service as orders
from src.workorders.models import (
    WorkOrder,
    WorkOrderEvent,
    WorkOrderStatus,
    WorkOrderStep,
)
from tests.organisations.support import headers_for
from tests.utils.lock_waits import wait_until_blocked

from .support import World, phone

# Importing the handlers registers the work order topic with the outbox.
import_module("src.workorders.outbox_handlers")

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
        method = "PATCH" if name in {"assign", "details"} else "POST"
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


async def test_only_somebody_else_can_release_after_work_on_an_open_minor_fault(
    w: World, shop: Workshop
) -> None:
    path = await w.vehicle()
    await w.call(path + "/block", phone(reason="Hold"))
    row = await w.call(path + "/defects", phone(safety=False, note="Dent"), code=201)
    await w.call(f"/defects/{row['id']}/work-order", {})
    await shop.deliver()
    await shop.repair(w.driver)
    assert (await shop.order())["status"] == "done"
    body = await w.release(path)
    for status in ("open", "done"):
        if status == "done":
            await shop.deliver()
        assert (await fault(w))["work_order_status"] == status
        assert (await w.call(path, by=w.manager))["release_stop"] is None
        await w.call(path + "/release", body, by=w.driver, code=409)
        assert (await w.call(path, by=w.driver))["release_stop"] == "own_repair"
    await w.call(path + "/release", body, by=w.manager)
    await w.call(path + "/block", phone(reason="Hold again"))
    await w.call(path + "/release", await w.release(path), by=w.driver)


@pytest.mark.parametrize("assignment_delivered", [False, True])
async def test_release_uses_current_order_assignee_while_switched_off(
    w: World, shop: Workshop, assignment_delivered: bool
) -> None:
    path = await w.vehicle()
    row = await w.call(path + "/defects", phone(safety=True, note="Brakes"), code=201)
    await shop.deliver()
    await shop.step("assign", w.manager, assigned_to=str(w.manager.id))
    if assignment_delivered:
        await shop.deliver()
    await shop.step("assign", w.manager, assigned_to=str(w.driver.id))
    await shop.step("start", w.driver)
    await w.call(f"/defects/{row['id']}/repair", {"note": "Fixed"})
    await service.set_app_enabled(
        w.db, organisation_id=w.org, app_key="workorders", enabled=False
    )
    await w.db.commit()

    body = await w.release(path)
    assert (await w.call(path, by=w.driver))["release_stop"] == "own_repair"
    await w.call(path + "/release", body, by=w.driver, code=409)
    assert (await w.call(path, by=w.manager))["release_stop"] is None
    released = await w.call(path + "/release", body, by=w.manager)
    assert "did not wait" in released["reason"]


@pytest.mark.parametrize("repaired_here", [False, True])
async def test_release_counts_a_completion_that_was_not_delivered_while_switched_off(
    w: World, shop: Workshop, repaired_here: bool
) -> None:
    path = await w.vehicle()
    await w.call(path + "/block", phone(reason="Hold"))
    row = await w.call(path + "/defects", phone(safety=False, note="Dent"), code=201)
    await w.call(f"/defects/{row['id']}/work-order", {})
    await shop.deliver()
    await shop.repair(w.driver)
    if repaired_here:
        await w.call(f"/defects/{row['id']}/repair", {"note": "Fixed"})
    await service.set_app_enabled(
        w.db, organisation_id=w.org, app_key="workorders", enabled=False
    )
    await w.db.commit()

    body = await w.release(path)
    assert (await w.call(path, by=w.driver))["release_stop"] == "own_repair"
    await w.call(path + "/release", body, by=w.driver, code=409)
    await w.call(path + "/release", body, by=w.manager)


async def test_release_counts_each_repair_since_the_last_release(
    w: World, shop: Workshop
) -> None:
    path = await w.vehicle()
    await w.call(path + "/block", phone(reason="Hold"))
    row = await w.call(path + "/defects", phone(safety=False, note="Dent"), code=201)
    await w.call(f"/defects/{row['id']}/work-order", {})
    await shop.deliver()
    await shop.repair(w.driver)
    await shop.deliver()
    await w.call(path + "/release", await w.release(path), by=w.manager)

    await w.call(path + "/block", phone(reason="Hold again"))
    await w.call(f"/defects/{row['id']}/repair", {"note": "Fixed"}, by=w.manager)
    body = await w.release(path)
    await w.call(path + "/release", body, by=w.manager, code=409)
    await w.call(path + "/release", body, by=w.driver)


async def test_release_waits_for_a_completion_in_progress(
    w: World, shop: Workshop
) -> None:
    path = await w.vehicle()
    await w.call(path + "/block", phone(reason="Hold"))
    row = await w.call(path + "/defects", phone(safety=False, note="Dent"), code=201)
    await w.call(f"/defects/{row['id']}/work-order", {})
    await shop.deliver()
    await shop.step("assign", w.manager, assigned_to=str(w.driver.id))
    order = await shop.step("start", w.driver)
    assert (await w.call(path, by=w.driver))["release_stop"] is None
    body = await w.release(path)
    async with async_session_factory() as other:
        await orders.change_status(
            other,
            w.org,
            order["id"],
            order["version"],
            WorkOrderStatus.DONE,
            actor_id=w.driver.id,
        )
        release = asyncio.create_task(
            w.call(path + "/release", body, by=w.driver, code=409)
        )
        try:
            await wait_until_blocked()
        finally:
            await other.commit()
            refused = await asyncio.wait_for(release, 20)
    assert "You repaired this vehicle" in refused["detail"]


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


@pytest.mark.parametrize("reopen", [False, True])
async def test_release_waits_when_work_goes_back_before_its_news(
    w: World, shop: Workshop, reopen: bool
) -> None:
    path = await w.vehicle()
    await w.call(path + "/defects", phone(safety=True, note="Brakes"), code=201)
    await shop.deliver()
    row = await fault(w)
    order = await shop.repair(w.driver)
    if reopen:
        order = await shop.step("close", w.manager)
    await shop.deliver()
    await w.call(f"/defects/{row['id']}/repair", {"note": "New pads"})
    body = await w.release(path)
    async with async_session_factory() as other:
        if reopen:
            await orders.change_status(
                other,
                w.org,
                order["id"],
                order["version"],
                WorkOrderStatus.OPEN,
                actor_id=w.manager.id,
            )
        else:
            await orders.send_back(
                other,
                w.org,
                order["id"],
                w.manager.id,
                schemas.WorkOrderReason(version=order["version"], reason="Still soft"),
            )
        release = asyncio.create_task(
            w.call(path + "/release", body, by=w.manager, code=409)
        )
        try:
            await wait_until_blocked()
        finally:
            await other.commit()
            refused = await asyncio.wait_for(release, 20)
    assert "not finished yet" in refused["detail"]
    assert (await w.call(path))["status"] == "blocked"
    # A new completion cannot release the vehicle until Fleet knows who did it.
    if reopen:
        await shop.repair(w.owner)
    else:
        await shop.step("complete", w.owner)
    await w.call(path + "/release", await w.release(path), by=w.manager, code=409)
    await shop.deliver()
    await w.call(path + "/release", await w.release(path), by=w.manager)


@pytest.mark.parametrize("clock_went_back", [False, True])
async def test_editing_the_order_details_after_completion_does_not_hold_release(
    w: World, shop: Workshop, clock_went_back: bool
) -> None:
    path = await w.vehicle()
    await w.call(path + "/defects", phone(safety=True, note="Brakes"), code=201)
    await shop.deliver()
    row = await fault(w)
    await shop.repair(w.driver)
    await shop.deliver()
    await shop.step("details", w.manager, title="Brake pads")
    if clock_went_back:
        # The edit came later but its clock says otherwise.
        await w.db.execute(
            update(WorkOrderEvent)
            .where(WorkOrderEvent.what == WorkOrderStep.EDITED.value)
            .values(created_at=utc_now() - timedelta(hours=1))
        )
        await w.db.commit()
    await w.call(f"/defects/{row['id']}/repair", {"note": "New pads"})
    await w.call(path + "/release", await w.release(path), by=w.manager)


@pytest.mark.parametrize("later_state", ["unchanged", "sent_back", "done_again"])
async def test_a_legacy_order_with_unannounced_changes_only_releases_if_done(
    w: World, shop: Workshop, later_state: str
) -> None:
    path = await w.vehicle()
    await w.call(path + "/defects", phone(safety=True, note="Brakes"), code=201)
    await shop.deliver()
    row = await fault(w)
    await shop.repair(w.driver)
    await shop.deliver()
    order = await shop.step("details", w.manager, title="Brake pads")
    if later_state != "unchanged":
        await shop.step("resume", w.manager, reason="Still soft")
    if later_state == "done_again":
        await shop.step("complete", w.manager)
    await w.db.execute(
        update(WorkOrder)
        .where(WorkOrder.id == order["id"])
        .values(announced_version=None)
    )
    await w.db.commit()
    await w.call(f"/defects/{row['id']}/repair", {"note": "New pads"})
    may_release = later_state == "unchanged"
    await w.call(
        path + "/release",
        await w.release(path),
        by=w.manager,
        code=200 if may_release else 409,
    )
    assert (await w.call(path))["status"] == (
        "in_service" if may_release else "blocked"
    )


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
