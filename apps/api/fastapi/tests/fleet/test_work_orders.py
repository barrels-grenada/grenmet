from datetime import timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from src.fleet import messages, work_orders
from src.fleet.models import Defect, Vehicle
from src.integration_events import IntegrationEvent
from src.organisations import entitlements, product_hooks, service
from src.outbox import Outbox
from src.utils.datetime import utc_now
from src.workorders.messages import WorkOrderChanged, WorkOrderCompletion

from .support import World, phone


@pytest.fixture(autouse=True)
def trust_the_simulated_workshop(monkeypatch: pytest.MonkeyPatch) -> None:
    """These tests feed synthetic replies; the real-order tests check settlement."""

    async def settled(*_args: object, **_kwargs: object) -> bool:
        return True

    monkeypatch.setattr(product_hooks, "order_is_settled", settled)


async def reply(
    w: World,
    row: dict[str, Any],
    version: int | None,
    status: str,
    kind: str = messages.SOURCE,
    org: str | None = None,
    repaired_by: UUID | None = None,
    assigned_to: UUID | None = None,
    phone_late: timedelta = timedelta(),
    lists_everybody: bool = True,
) -> None:
    now = utc_now()
    data = WorkOrderChanged(
        organisation_id=w.org,
        repaired_by=repaired_by,
        assigned_to=assigned_to,
        repaired_at=now if repaired_by and lists_everybody else None,
        completions=[
            WorkOrderCompletion(by=repaired_by, at=now - phone_late, recorded_at=now)
        ]
        if repaired_by and status == "done" and lists_everybody
        else [],
        source_kind=kind,
        source_id=row["id"],
        request_id=row["request_id"],
        order_id=None if status == "refused" else "wo_1",
        order_number=None if status == "refused" else "WO-2026-0001",
        version=version,
        status=status,
        reason="Private reply",
    )
    event = IntegrationEvent(
        uuid4(),
        "workorders.order_changed",
        1,
        "workorders",
        org or w.org,
        utc_now(),
        data,
    )
    await work_orders.receive(w.db, event)
    await w.db.commit()


@pytest.mark.parametrize("known", [False, True])
async def test_product_off(
    w: World, monkeypatch: pytest.MonkeyPatch, known: bool
) -> None:
    if known:
        monkeypatch.setitem(entitlements.PRODUCTS, "workorders", "Work orders")
        await service.set_app_enabled(
            w.db, organisation_id=w.org, app_key="workorders", enabled=False
        )
        await w.db.commit()
    else:
        monkeypatch.delitem(entitlements.PRODUCTS, "workorders", raising=False)
    path = await w.vehicle()
    await w.call(path + "/defects", phone(safety=True, note="Fault"), code=201)
    row = (await w.call("/defects"))["data"][0]
    assert row["work_order_status"] == "not_asked"
    assert row["request_id"] is None
    assert (await w.call(path))["status"] == "blocked"
    refused = await w.call("/defects/" + row["id"] + "/work-order", {}, code=409)
    assert "switched off" in refused["detail"]
    manual = await w.call(path + "/defects", phone(safety=False, note="Dent"), code=201)
    await w.call("/defects/" + manual["id"] + "/work-order", {}, code=409)
    assert (
        await w.db.scalar(select(Outbox.id).where(Outbox.topic == messages.TOPIC))
        is None
    )


async def test_requests_refusal_and_stale_events(
    w: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(entitlements.PRODUCTS, "workorders", "Work orders")
    await service.set_app_enabled(
        w.db, organisation_id=w.org, app_key="workorders", enabled=True
    )
    await w.db.commit()
    path = await w.vehicle()
    for safety in (True, False):
        await w.call(
            path + "/defects", phone(safety=safety, note="Private note"), code=201
        )
    safety_row = (await w.call("/defects?safety=true"))["data"][0]
    ordinary = (await w.call("/defects?safety=false"))["data"][0]
    assert ordinary["request_id"] is None
    await w.call("/defects/" + ordinary["id"] + "/work-order", {})
    order = "/defects/" + safety_row["id"] + "/work-order"
    await w.call(order, {}, code=409)
    await reply(w, safety_row, None, "refused")
    await reply(w, safety_row, None, "refused")
    refused = (await w.call("/defects?safety=true"))["data"][0]
    assert refused["work_order_reason"] == "Private reply"
    assert refused["work_order_version"] is None
    assert refused["work_order_status"] == "refused"
    current = await w.call(order, {})
    assert current["request_id"] != safety_row["request_id"]
    await reply(w, current, 2, "done")
    await reply(w, current, 1, "open")
    await reply(w, current, 2, "open")
    await reply(w, safety_row, None, "refused")
    await reply(w, current, None, "refused")
    await reply(w, current, 7, "open", kind="other")
    await reply(w, current, 8, "open", org="other")
    row = (await w.call("/defects?safety=true"))["data"][0]
    assert row["work_order_status"] == "done"
    assert row["status"] == "open"
    assert (await w.call(path))["status"] == "blocked"
    queued = (
        await w.db.scalars(select(Outbox.payload).where(Outbox.topic == messages.TOPIC))
    ).all()
    assert sorted(msg["priority"] for msg in queued) == ["normal", "urgent", "urgent"]
    assert all(msg["title"] == "Vehicle 3: Defect" for msg in queued)
    assert all(msg["description"] == "Private note" for msg in queued)
    assert all("reported_by" not in msg and "holder_name" not in msg for msg in queued)
    assert str(w.owner.id) not in str(queued)
    assert {msg["place"] for msg in queued} == {"Depot"}


async def test_cancelled_retry_and_external_repairer(
    w: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(entitlements.PRODUCTS, "workorders", "Work orders")
    await service.set_app_enabled(
        w.db, organisation_id=w.org, app_key="workorders", enabled=True
    )
    await w.db.commit()
    path = await w.vehicle()
    await w.call(path + "/block", phone(reason="Hold"))
    defect = await w.call(path + "/defects", phone(safety=False, note="Dent"), code=201)
    route = "/defects/" + defect["id"]
    first = await w.call(route + "/work-order", {})
    await reply(w, first, 1, "cancelled")
    current = await w.call(route + "/work-order", {})
    assert current["request_id"] != first["request_id"]
    await reply(w, current, 2, "done", repaired_by=w.owner.id)
    row = (await w.call("/defects"))["data"][0]
    assert row["work_order_repaired_by"] == str(w.owner.id)
    await w.grant(w.driver, "workshop")
    await w.call(route + "/repair", {"note": "Fixed"}, by=w.driver)
    await w.call(path + "/release", await w.release(path), code=409)
    await w.call(path + "/release", await w.release(path), by=w.manager)
    await w.call(path + "/block", phone(reason="Hold"))
    await w.call(path + "/release", await w.release(path))


async def test_everybody_who_repaired_is_kept_from_releasing(
    w: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The order is sent back after the first repair and done again by another."""
    monkeypatch.setitem(entitlements.PRODUCTS, "workorders", "Work orders")
    await service.set_app_enabled(
        w.db, organisation_id=w.org, app_key="workorders", enabled=True
    )
    await w.db.commit()
    path = await w.vehicle()
    await w.call(path + "/block", phone(reason="Hold"))
    defect = await w.call(path + "/defects", phone(safety=False, note="Dent"), code=201)
    route = "/defects/" + defect["id"]
    asked = await w.call(route + "/work-order", {})
    await reply(w, asked, 2, "done", repaired_by=w.owner.id)
    await reply(w, asked, 3, "in_progress")
    row = (await w.call("/defects"))["data"][0]
    assert row["work_order_repaired_by"] is None
    await reply(w, asked, 4, "done", repaired_by=w.driver.id)
    # The same news again with a later version is not another repair.
    await reply(w, asked, 5, "closed", repaired_by=w.driver.id)
    await w.grant(w.driver, "workshop")
    await w.call(route + "/repair", {"note": "Fixed"}, by=w.driver)
    refused = await w.call(path + "/release", await w.release(path), code=409)
    assert "You repaired this vehicle" in refused["detail"]
    await w.call(path + "/release", await w.release(path), by=w.manager)
    # A repair from before the last release does not count for the next one.
    await w.call(path + "/block", phone(reason="Hold"))
    await w.call(path + "/release", await w.release(path))


async def _switch(w: World, enabled: bool) -> None:
    await service.set_app_enabled(
        w.db, organisation_id=w.org, app_key="workorders", enabled=enabled
    )
    await w.db.commit()


async def _a_moment_later(w: World, path: str) -> None:
    """Messages carry whole seconds, so news after a release has to be a second later."""
    vehicle = await w.db.get_one(
        Vehicle, UUID(path.split("/")[-1]), populate_existing=True
    )
    assert vehicle.released_at is not None
    vehicle.released_at -= timedelta(seconds=2)
    await w.db.commit()


async def _ordered(w: World, monkeypatch: pytest.MonkeyPatch) -> tuple[str, Any]:
    """A blocked vehicle with a fault that the workshop has an order for."""
    monkeypatch.setitem(entitlements.PRODUCTS, "workorders", "Work orders")
    await _switch(w, True)
    path = await w.vehicle()
    await w.call(path + "/block", phone(reason="Hold"))
    defect = await w.call(path + "/defects", phone(safety=False, note="Dent"), code=201)
    return path, await w.call(f"/defects/{defect['id']}/work-order", {})


async def test_nothing_waits_for_an_order_while_work_orders_is_off(
    w: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, asked = await _ordered(w, monkeypatch)
    await reply(w, asked, 2, "in_progress", assigned_to=w.owner.id)
    await w.call(f"/defects/{asked['id']}/repair", {"note": "Fixed"}, by=w.manager)
    await w.grant(w.driver, "manager")
    assert (await w.call(path, by=w.driver))["release_stop"] == "unfinished_order"
    await _switch(w, False)
    # Who has the order, and who recorded the repair, still leave it to somebody else.
    for person in (w.owner, w.manager):
        assert (await w.call(path, by=person))["release_stop"] == "own_repair"
        release = await w.release(path)
        await w.call(path + "/release", release, by=person, code=409)
    await w.call(path + "/release", await w.release(path), by=w.driver)
    # The history says that this release did not wait for the order.
    last = (await w.call(path + "/history"))["data"][0]
    assert last["action"] == "released"
    assert "did not wait for a work order" in last["reason"]
    assert last["reason"].endswith("WO-2026-0001.")


async def test_an_order_that_can_go_on_again_holds_the_next_release(
    w: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, asked = await _ordered(w, monkeypatch)
    await reply(w, asked, 2, "in_progress", assigned_to=w.owner.id)
    await w.call(f"/defects/{asked['id']}/repair", {"note": "Fixed"}, by=w.manager)
    await w.grant(w.driver, "manager")
    await _switch(w, False)
    await w.call(path + "/release", await w.release(path), by=w.driver)
    await w.call(path + "/block", phone(reason="Hold"))
    # Off: that order belongs to the release before. On: work on it can go on.
    assert (await w.call(path))["release_stop"] is None
    await _switch(w, True)
    for person in (w.owner, w.driver):
        assert (await w.call(path, by=person))["release_stop"] == "unfinished_order"
    await _a_moment_later(w, path)
    await reply(w, asked, 3, "done", repaired_by=w.owner.id, assigned_to=w.owner.id)
    assert (await w.call(path))["release_stop"] == "own_repair"
    await w.call(path + "/release", await w.release(path), by=w.driver)
    defect = await w.db.get_one(Defect, UUID(asked["id"]), populate_existing=True)
    assert defect.work_order_assigned_to is None


async def test_news_that_names_only_one_person_keeps_them_from_the_release(
    w: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A version that sends no list of completions says only who repaired it."""
    path, asked = await _ordered(w, monkeypatch)
    await w.grant(w.driver, "manager")
    old = {"repaired_by": w.owner.id, "lists_everybody": False}
    await reply(w, asked, 2, "done", **old)
    await reply(w, asked, 3, "closed", **old)
    await w.call(f"/defects/{asked['id']}/repair", {"note": "Fixed"}, by=w.manager)
    assert (await w.call(path))["release_stop"] == "own_repair"
    assert (await w.call(path, by=w.driver))["release_stop"] is None


async def test_a_phone_whose_clock_is_behind_hides_no_repair(
    w: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, asked = await _ordered(w, monkeypatch)
    await w.grant(w.driver, "manager")
    await w.call(path + "/release", await w.release(path), by=w.driver)
    await _a_moment_later(w, path)
    await w.call(path + "/block", phone(reason="Hold"))
    day = timedelta(days=1)
    await reply(w, asked, 2, "done", repaired_by=w.owner.id, phone_late=day)
    await w.call(f"/defects/{asked['id']}/repair", {"note": "Fixed"}, by=w.manager)
    assert (await w.call(path))["release_stop"] == "own_repair"
    assert (await w.call(path, by=w.driver))["release_stop"] is None


async def test_text_the_database_cannot_keep_is_refused(w: World) -> None:
    path = await w.vehicle()
    await w.call(path + "/defects", phone(safety=False, note="Bad\x00"), code=422)


@pytest.mark.parametrize("asked_again", [False, True])
async def test_news_that_arrives_late_still_names_the_first_repairer(
    w: World, monkeypatch: pytest.MonkeyPatch, asked_again: bool
) -> None:
    """The first completion is delivered after the send-back, or after the order was
    cancelled and asked for again. Whoever did that repair does not release."""
    monkeypatch.setitem(entitlements.PRODUCTS, "workorders", "Work orders")
    await service.set_app_enabled(
        w.db, organisation_id=w.org, app_key="workorders", enabled=True
    )
    await w.db.commit()
    path = await w.vehicle()
    await w.call(path + "/block", phone(reason="Hold"))
    defect = await w.call(path + "/defects", phone(safety=False, note="Dent"), code=201)
    route = "/defects/" + defect["id"]
    first = asked = await w.call(route + "/work-order", {})
    await reply(w, asked, 3, "cancelled" if asked_again else "in_progress")
    if asked_again:
        asked = await w.call(route + "/work-order", {})
    await reply(w, first, 2, "done", repaired_by=w.owner.id)
    row = (await w.call("/defects"))["data"][0]
    # It names a person and moves nothing else.
    assert row["work_order_status"] == ("requested" if asked_again else "in_progress")
    assert row["work_order_repaired_by"] is None
    await reply(w, asked, 4, "done", repaired_by=w.driver.id)
    stored = await w.db.scalar(select(Defect).where(Defect.id == UUID(defect["id"])))
    assert stored is not None
    await w.db.refresh(stored)
    assert sorted(entry["by"] for entry in stored.work_order_repairs) == sorted(
        [str(w.owner.id), str(w.driver.id)]
    )
    await w.grant(w.driver, "workshop")
    await w.call(route + "/repair", {"note": "Fixed"}, by=w.driver)
    refused = await w.call(path + "/release", await w.release(path), code=409)
    assert "You repaired this vehicle" in refused["detail"]
    await w.call(path + "/release", await w.release(path), by=w.manager)


async def test_each_request_for_a_defect_has_a_higher_number(
    w: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(entitlements.PRODUCTS, "workorders", "Work orders")
    await service.set_app_enabled(
        w.db, organisation_id=w.org, app_key="workorders", enabled=True
    )
    await w.db.commit()
    path = await w.vehicle()
    defect = await w.call(path + "/defects", phone(safety=False, note="Dent"), code=201)
    for _ in range(3):
        asked = await w.call("/defects/" + defect["id"] + "/work-order", {})
        await reply(w, asked, None, "refused")
    queued = await w.db.scalars(
        select(Outbox.payload).where(Outbox.topic == messages.TOPIC)
    )
    assert sorted(message["request_number"] for message in queued) == [1, 2, 3]
