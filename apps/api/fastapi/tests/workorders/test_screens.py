"""What the screens need: order, history, phone times, photos of the fault, counts."""

import asyncio
import io
import threading
import uuid
from datetime import timedelta
from typing import Any

import httpx
import pytest
from PIL import Image
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events, outbox
from src.auth.models import User
from src.database import async_session_factory
from src.domain_manifest import Domain, EventConsumer, EventDef
from src.integration_events import EventCatalogue
from src.models import BaseModel
from src.storage import service as storage
from src.storage import uploads
from src.storage.models import OrgUpload
from src.utils.datetime import utc_now
from src.workorders import photos, service
from src.workorders.models import WorkOrder, WorkOrderEvent, WorkOrderLine
from src.workorders.register import DOMAIN
from tests.incidents.test_attachments_and_links import _upload
from tests.organisations.support import headers_for
from tests.storage.test_uploads import FakeStore
from tests.workorders.test_routes import (
    API,
    ASSET,
    ORDER,
    TEMPLATE,
    World,
    create,
    post,
    tick,
    world,
)

pytestmark = pytest.mark.asyncio
SOLVED = "inspections.finding_solved"
COPY = "workorders.copy_photo"


async def _ok(res: httpx.Response) -> dict[str, Any]:
    assert res.status_code in (200, 201), res.text
    data: dict[str, Any] = res.json()
    return data


async def _get(client: httpx.AsyncClient, w: World, path: str, **params: Any) -> Any:
    return await _ok(
        await client.get(f"{API}/{path}", headers=w.headers(), params=params)
    )


async def _assigned(client: httpx.AsyncClient, w: World, order_id: str) -> str:
    url = f"{API}/orders/{order_id}"
    await _ok(
        await client.patch(
            url,
            headers=w.headers(),
            json={"version": 1, "assigned_to": str(w.officer.id)},
        )
    )
    return url


async def _from_finding(
    db: AsyncSession, w: World, finding: str, **more: Any
) -> WorkOrder:
    await outbox.enqueue(
        db,
        topic="workorders.open",
        organisation_id=w.org,
        dedupe_key=uuid.uuid4().hex,
        payload={
            "organisation_id": w.org,
            "source_kind": "inspections.finding",
            "source_id": finding,
            "request_id": uuid.uuid4().hex,
            "title": "Cracked sign",
            "description": "",
            "place": None,
            "priority": "high",
            **more,
        },
    )
    await db.commit()
    await outbox.drain(db, only_topics=["workorders.open"])
    order = await db.scalar(select(WorkOrder).where(WorkOrder.source_id == finding))
    assert order is not None
    return order


# --- W1, W8, W10: the list and the counts ----------------------------------------------


async def test_sorting_filters_and_the_summary(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    other = await world(db_async, async_client)
    await create(async_client, other, "orders", **ORDER)
    now = utc_now()
    ids = {}
    for name, priority, due, age in (
        ("over", "urgent", -9, 0),
        ("none", "low", None, 40),
        ("soon", "low", 3, 20),
        ("late", "normal", -2, 8),
        ("fresh", "high", 5, 7),
    ):
        body = {**ORDER, "title": name, "priority": priority}
        body["due_at"] = (
            None if due is None else (now + timedelta(days=due)).isoformat()
        )
        row = await create(async_client, w, "orders", **body)
        ids[name] = row["id"]
        await db_async.execute(
            update(WorkOrder)
            .where(WorkOrder.id == row["id"])
            .values(created_at=now - timedelta(days=age, minutes=1))
        )
    await db_async.commit()
    await _ok(
        await post(
            async_client,
            f"{API}/orders/{ids['over']}/cancel",
            headers=w.headers(),
            json={"version": 1, "reason": "Twice"},
        )
    )
    await _assigned(async_client, w, ids["soon"])

    async def titles(**params: Any) -> list[str]:
        page = await _get(async_client, w, "orders", **params)
        return [row["title"] for row in page["data"]]

    assert await titles(sort="due") == ["late", "soon", "fresh", "none", "over"]
    assert await titles(sort="priority") == ["fresh", "late", "soon", "none", "over"]
    assert await titles() == ["over", "fresh", "late", "soon", "none"]
    assert set(await titles(unassigned="true")) == {"none", "late", "fresh"}
    assert set(await titles(priority=["high", "normal"])) == {"fresh", "late"}
    counts = await _get(async_client, w, "orders/summary")
    assert counts["by_status"] == {
        "open": 3,
        "assigned": 1,
        "in_progress": 0,
        "waiting": 0,
        "done": 0,
        "closed": 0,
        "cancelled": 1,
    }
    assert (counts["late"], counts["unassigned"], counts["to_check"]) == (1, 3, 0)
    assert counts["age"] == {"days_0_to_7": 1, "days_8_to_30": 2, "over_30_days": 1}
    refused = await async_client.get(
        f"{API}/orders/summary", headers=w.headers(w.reporter)
    )
    assert refused.status_code == 403


# --- W9: what may I do -------------------------------------------------------------------


async def test_me_names_the_keys_held(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    url = f"{API}/me"
    mine = await _ok(await async_client.get(url, headers=w.headers(w.reporter)))
    assert mine == {"user_id": str(w.reporter.id), "can": ["workorders.orders.report"]}
    officer = await _ok(await async_client.get(url, headers=w.headers(w.officer)))
    assert "workorders.orders.start" in officer["can"]
    assert "workorders.orders.close" not in officer["can"]
    stranger = await world(db_async, async_client)
    res = await async_client.get(url, headers=headers_for(stranger.owner, w.org))
    assert res.status_code == 404


async def test_an_officer_takes_an_open_order(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    order = await create(async_client, w, "orders", **ORDER)
    url = f"{API}/orders/{order['id']}"
    officer = w.headers(w.officer)

    async def take(user: User, version: int = 1, **headers: str) -> httpx.Response:
        return await post(
            async_client,
            f"{url}/take",
            headers=w.headers(user) | headers,
            json={"version": version},
        )

    assert (await take(w.reporter)).status_code == 403
    press = {"Idempotency-Key": "one press"}
    taken = await _ok(await take(w.officer, **press))
    assert (taken["status"], taken["version"]) == ("assigned", 2)
    assert taken["assigned_to"] == str(w.officer.id)
    step = taken["history"][-1]
    assert (step["what"], step["by"]) == ("assigned", str(w.officer.id))
    # The same press again is no second try; somebody else comes too late.
    assert await _ok(await take(w.officer, **press)) == taken
    assert (await take(w.manager)).status_code == 409
    late = await take(w.manager, version=2)
    assert late.status_code == 409
    assert "open" in late.json()["detail"]
    started = await post(
        async_client, f"{url}/start", headers=officer, json={"version": 2}
    )
    assert (await _ok(started))["status"] == "in_progress"


# --- W2, W4, W11: ticks, history, the phone's time -----------------------------------------


async def test_ticks_made_without_signal_all_arrive(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    checks = [{"label": "Safe", "required": True}, {"label": "Clean"}]
    template = await create(
        async_client, w, "templates", **{**TEMPLATE, "checks": checks}
    )
    order = await create(async_client, w, "orders", **ORDER, template_id=template["id"])
    url = await _assigned(async_client, w, order["id"])
    officer = w.headers(w.officer)
    await _ok(
        await post(async_client, f"{url}/start", headers=officer, json={"version": 2})
    )
    bare = await async_client.patch(
        f"{url}/checks/{order['checks'][0]['id']}", headers=officer, json={"done": True}
    )
    assert bare.status_code == 400
    for check in order["checks"]:
        row = await _ok(
            await tick(async_client, f"{url}/checks/{check['id']}", headers=officer)
        )
    assert row["version"] == 3
    first = row["checks"][0]
    # Somebody else setting what is set already changes neither the name nor the time.
    again = await _ok(
        await tick(async_client, f"{url}/checks/{first['id']}", headers=w.headers())
    )
    assert again["checks"][0] == first
    done = await _ok(
        await post(
            async_client, f"{url}/complete", headers=officer, json={"version": 3}
        )
    )
    # The late repeat of a tick is no error after completion either.
    late = await tick(async_client, f"{url}/checks/{first['id']}", headers=officer)
    assert (done["status"], late.status_code) == ("done", 200)


async def test_the_newest_change_of_a_tick_counts(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    checks = [{"label": "Safe", "required": True}]
    template = await create(
        async_client, w, "templates", **{**TEMPLATE, "checks": checks}
    )
    order = await create(async_client, w, "orders", **ORDER, template_id=template["id"])
    url = await _assigned(async_client, w, order["id"])
    officer = w.headers(w.officer)
    now = utc_now().replace(microsecond=0)

    async def sent(done: bool, minutes: int) -> bool:
        """Set the item ``minutes`` ago; whether it is done now."""
        row = await _ok(
            await tick(
                async_client,
                f"{url}/checks/{order['checks'][0]['id']}",
                headers=officer,
                done=done,
                occurred_at=(now - timedelta(minutes=minutes)).isoformat() + "Z",
            )
        )
        return row["checks"][0]["done_by"] is not None

    # Ticked 30 minutes ago and cleared 20 minutes ago; the tick arrives last.
    assert await sent(False, 20) is False
    assert await sent(True, 30) is False
    assert await sent(True, 10) is True
    # Setting what is set already is a change too: it is the newest word on the item.
    assert await sent(True, 4) is True
    assert await sent(False, 8) is True

    await _ok(
        await post(async_client, f"{url}/start", headers=officer, json={"version": 2})
    )
    await _ok(
        await post(
            async_client, f"{url}/complete", headers=officer, json={"version": 3}
        )
    )
    # An older change is no error on a completed order; a newer one is.
    assert await sent(False, 8) is True
    late = await tick(
        async_client,
        f"{url}/checks/{order['checks'][0]['id']}",
        headers=officer,
        done=False,
    )
    assert late.status_code == 409
    for step, body in (
        ("close", {"version": 4}),
        ("reopen", {"version": 5}),
    ):
        await _ok(
            await post(
                async_client, f"{url}/{step}", headers=w.headers(w.manager), json=body
            )
        )
    # A tick from before the reopening does not count for the new round of work.
    assert await sent(True, 1) is False


async def test_the_history_keeps_reasons_names_and_both_times(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    order = await create(async_client, w, "orders", **ORDER)
    url = await _assigned(async_client, w, order["id"])
    # The order was given out three hours ago; the phone had no signal since.
    now = utc_now().replace(microsecond=0)
    await db_async.execute(
        update(WorkOrderEvent)
        .where(WorkOrderEvent.order_id == order["id"])
        .values(at=now - timedelta(hours=3))
    )
    await db_async.commit()
    officer = w.headers(w.officer)

    def ago(minutes: int) -> str:
        return (now - timedelta(minutes=minutes)).isoformat() + "Z"

    async def step(action: str, version: int, minutes: int, **more: Any) -> Any:
        return await _ok(
            await post(
                async_client,
                f"{url}/{action}",
                headers=officer,
                json={"version": version, "occurred_at": ago(minutes), **more},
            )
        )

    row = await step("start", 2, 120)
    assert row["started_at"] == ago(120)
    # A correction from the office in between does not make the phone's time wrong.
    await _ok(
        await async_client.patch(
            f"{url}/details", headers=w.headers(), json={"version": 3, "title": "Lamp"}
        )
    )
    row = await step("pause", 4, 90, reason="No lamp")
    assert (row["waiting_since"], row["waiting_reason"]) == (ago(90), "No lamp")
    row = await step("start", 5, 60)
    assert (row["waiting_since"], row["started_at"]) == (None, ago(120))
    # Before the last step, and in the future: the server's time counts instead.
    row = await step("pause", 6, 100, reason="Rain")
    assert row["waiting_since"] not in (ago(100), None)
    row = await step("start", 7, -30)
    history = row["history"]
    assert [entry["what"] for entry in history] == [
        "opened",
        "assigned",
        "started",
        "edited",
        "paused",
        "resumed",
        "paused",
        "resumed",
    ]
    assert [entry["reason"] for entry in history if entry["reason"]] == [
        "No lamp",
        "Rain",
    ]
    assert history[2]["at"] == history[2]["occurred_at"] == ago(120)
    assert history[2]["recorded_at"] >= ago(0)
    assert history[2]["by"] == str(w.officer.id)
    assert history[2]["by_name"] == "Test User"
    assert history[-1]["occurred_at"] == ago(-30)
    assert history[-1]["at"] == history[-1]["recorded_at"]


async def test_hiding_the_reason_for_sending_back_hides_it_in_the_history(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    order = await create(async_client, w, "orders", **ORDER)
    url = await _assigned(async_client, w, order["id"])
    for version, action in ((2, "start"), (3, "complete")):
        await _ok(
            await post(
                async_client,
                f"{url}/{action}",
                headers=w.headers(w.officer),
                json={"version": version},
            )
        )
    back = await _ok(
        await post(
            async_client,
            f"{url}/resume",
            headers=w.headers(),
            json={"version": 4, "reason": "Mr Visitor fell"},
        )
    )
    assert back["history"][-1]["what"] == "sent_back"
    assert back["history"][-1]["reason"] == "Mr Visitor fell"
    hidden = await post(
        async_client,
        f"{url}/lines/{back['lines'][0]['id']}/hide",
        headers=w.headers(),
        json={"reason": "A name"},
    )
    assert hidden.status_code == 200
    assert "Visitor" not in hidden.text


# --- W5, W6: correcting an order and giving it a checklist -----------------------------------


async def test_an_order_without_a_place_or_checks_can_be_put_right(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w, other = (
        await world(db_async, async_client),
        await world(db_async, async_client),
    )
    order = await _from_finding(db_async, w, uuid.uuid4().hex)
    assert order.place == "Not given"
    url = f"{API}/orders/{order.id}/details"
    asset = await create(async_client, w, "assets", **ASSET)
    foreign = await create(async_client, other, "assets", **ASSET)
    template = await create(async_client, w, "templates", **TEMPLATE)

    async def change(version: int, **body: Any) -> httpx.Response:
        return await async_client.patch(
            url, headers=w.headers(), json={"version": version, **body}
        )

    row = await _ok(
        await change(1, place="Stand 3", description="Left side", asset_id=asset["id"])
    )
    assert (row["place"], row["description"], row["asset_id"]) == (
        "Stand 3",
        "Left side",
        asset["id"],
    )
    assert (await change(2, asset_id=foreign["id"])).status_code == 404
    row = await _ok(await change(2, template_id=template["id"], asset_id=None))
    assert row["asset_id"] is None
    first = len(TEMPLATE["checks"])
    assert len(row["checks"]) == first
    row = await _ok(await change(3, checks=[{"label": "Lamp lit", "required": True}]))
    assert row["checks"][-1]["label"] == "Lamp lit"
    assert [check["position"] for check in row["checks"]] == list(range(first + 1))
    for body in (
        {"checks": [{"label": "A"}], "template_id": template["id"]},
        {"checks": []},
        {"place": None},
    ):
        assert (await change(4, **body)).status_code == 422, body
    # The new required check holds the work back; after completion none can be added.
    await _ok(
        await async_client.patch(
            f"{API}/orders/{order.id}",
            headers=w.headers(),
            json={"version": 4, "team": "Electrical"},
        )
    )
    path = f"{API}/orders/{order.id}"
    await _ok(
        await post(
            async_client, f"{path}/start", headers=w.headers(), json={"version": 5}
        )
    )
    early = await post(
        async_client, f"{path}/complete", headers=w.headers(), json={"version": 6}
    )
    assert early.status_code == 409
    for check in row["checks"]:
        await _ok(
            await tick(
                async_client, f"{path}/checks/{check['id']}", headers=w.headers()
            )
        )
    await _ok(
        await post(
            async_client, f"{path}/complete", headers=w.headers(), json={"version": 6}
        )
    )
    assert (await change(7, checks=[{"label": "More"}])).status_code == 409


# --- W3: the photos of the fault ----------------------------------------------------------


@pytest.fixture
def store(monkeypatch: pytest.MonkeyPatch) -> FakeStore:
    """The fake store with real JPEG bytes, and the photo purpose of inspections until
    that module is in the same tree."""
    fake = FakeStore()
    buffer = io.BytesIO()
    Image.new("RGB", (8, 8), (10, 20, 30)).save(buffer, "JPEG")
    monkeypatch.setattr(fake, "get_object", lambda _key: buffer.getvalue())
    monkeypatch.setattr(storage, "storage_service", fake)
    if "inspection-photo" not in uploads.PURPOSES:
        monkeypatch.setitem(
            uploads.PURPOSES,
            "inspection-photo",
            uploads.Purpose(
                app="inspections",
                max_bytes=10 * 1024 * 1024,
                public=False,
                strip_metadata=True,
                read_key="inspections.findings.read",
            ),
        )
    return fake


async def test_photos_of_the_fault_are_copied_and_only_the_senders_own(
    async_client: httpx.AsyncClient, db_async: AsyncSession, store: FakeStore
) -> None:
    w, other = (
        await world(db_async, async_client),
        await world(db_async, async_client),
    )
    photo = "inspection-photo"
    good = await _upload(db_async, w.org, w.owner, app="inspections", purpose=photo)
    foreign = await _upload(
        db_async, other.org, other.owner, app="inspections", purpose=photo
    )
    private = await _upload(
        db_async, w.org, w.owner, app="incidents", purpose="incident-photo"
    )
    unfinished = await _upload(
        db_async, w.org, w.owner, app="inspections", purpose=photo, complete=False
    )
    order = await _from_finding(
        db_async,
        w,
        uuid.uuid4().hex,
        photo_ids=[str(i) for i in (good, foreign, private, unfinished)],
        latitude=12.0042,
        longitude=-61.7862,
    )
    row = await _get(async_client, w, f"orders/{order.id}")
    assert (row["latitude"], row["longitude"]) == (12.0042, -61.7862)
    assert len(row["lines"]) == 4
    assert all(line["from_source"] and not line["file_id"] for line in row["lines"])
    await outbox.drain(db_async, only_topics=[COPY])
    row = await _get(async_client, w, f"orders/{order.id}")
    copied = [line for line in row["lines"] if line["file_id"]]
    assert len(copied) == 1
    assert [line["photo_missing"] for line in row["lines"]].count(True) == 3
    copy = await db_async.get(OrgUpload, uuid.UUID(copied[0]["file_id"]))
    assert copy is not None
    assert copy.id != good
    assert (copy.organisation_id, copy.purpose) == (w.org, "workorder-photo")
    assert set(store.objects) == {copy.object_key}
    assert store.deleted == []
    read = f"/api/v1/storage/files/{copy.id}"
    officer = await async_client.get(read, headers=w.headers(w.officer))
    reporter = await async_client.get(read, headers=w.headers(w.reporter))
    assert (officer.status_code, reporter.status_code) == (200, 404)
    original = f"/api/v1/storage/files/{good}"
    assert (
        await async_client.get(original, headers=w.headers(w.officer))
    ).status_code == 404


async def _one_photo(
    db: AsyncSession, w: World, store: FakeStore
) -> tuple[str, uuid.UUID]:
    """An order with one photo to copy: the order's id and the id of the message."""
    good = await _upload(
        db, w.org, w.owner, app="inspections", purpose="inspection-photo"
    )
    order = await _from_finding(db, w, uuid.uuid4().hex, photo_ids=[str(good)])
    order_id = order.id
    message = await db.scalar(
        select(outbox.Outbox.id).where(
            outbox.Outbox.topic == COPY, outbox.Outbox.organisation_id == w.org
        )
    )
    assert message is not None
    assert store.objects == {}
    return order_id, message


async def test_a_line_can_be_hidden_while_its_photo_is_copied(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    store: FakeStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    w = await world(db_async, async_client)
    order_id, message_id = await _one_photo(db_async, w, store)
    officer = w.officer.id
    copying, hidden = threading.Event(), threading.Event()
    read = store.get_object

    def slow(key: str) -> bytes | None:
        copying.set()
        assert hidden.wait(20), "the line stayed locked during the copy"
        return read(key)

    monkeypatch.setattr(store, "get_object", slow)

    async def hide() -> None:
        assert await asyncio.to_thread(copying.wait, 20)
        async with async_session_factory() as other:
            await other.execute(text("SET lock_timeout = '3s'"))
            line = await other.scalar(
                select(WorkOrderLine).where(WorkOrderLine.order_id == order_id)
            )
            assert line is not None
            await service.hide_line(
                other, w.org, order_id, line.id, officer, "Wrong photo"
            )
            await other.commit()
        hidden.set()

    await asyncio.gather(outbox.drain(db_async, only_topics=[COPY]), hide())
    line = await db_async.scalar(
        select(WorkOrderLine)
        .where(WorkOrderLine.order_id == order_id)
        .execution_options(populate_existing=True)
    )
    assert line is not None
    # The copy's id is the message's id, so a repeat writes the same object.
    assert (line.file_id, line.hidden_file_id) == (None, message_id)
    link = await async_client.get(
        f"/api/v1/storage/files/{message_id}", headers=w.headers(w.officer)
    )
    assert link.status_code == 404


async def test_a_copy_that_runs_twice_leaves_one_object(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    store: FakeStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    w = await world(db_async, async_client)
    order_id, message_id = await _one_photo(db_async, w, store)
    # A failed delivery rolls back, which expires every loaded row.
    path, headers = f"{API}/orders/{order_id}", w.headers()
    write, writes = store.put_object, []

    def stored_then_lost(key: str, data: bytes, **more: Any) -> None:
        write(key, data, **more)
        writes.append(key)
        if len(writes) == 1:
            raise RuntimeError("the answer was lost")

    monkeypatch.setattr(store, "put_object", stored_then_lost)
    later = utc_now()
    for _ in range(3):
        await outbox.drain(db_async, only_topics=[COPY], now=later)
        later += timedelta(hours=2)
    assert len(writes) == 2
    row = await _ok(await async_client.get(path, headers=headers))
    assert row["lines"][0]["file_id"] == str(message_id)
    copy = await db_async.get(OrgUpload, message_id)
    assert copy is not None
    assert set(store.objects) == {copy.object_key}


@pytest.mark.parametrize("slow_call", ["get_object", "put_object"])
async def test_a_copy_that_takes_too_long_is_tried_again_later(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    store: FakeStore,
    monkeypatch: pytest.MonkeyPatch,
    slow_call: str,
) -> None:
    w = await world(db_async, async_client)
    order_id, message_id = await _one_photo(db_async, w, store)
    # A failed delivery rolls back, which expires every loaded row.
    path, headers = f"{API}/orders/{order_id}", w.headers()
    done = threading.Event()
    with monkeypatch.context() as slow:
        slow.setattr(uploads, "COPY_CALL_SECONDS", 0.05)
        slow.setattr(store, slow_call, lambda *_args, **_more: done.wait(20))
        try:
            await outbox.drain(db_async, only_topics=[COPY])
            assert not done.is_set()
        finally:
            done.set()
    message = await db_async.get(outbox.Outbox, message_id, populate_existing=True)
    assert message is not None
    assert (message.status, message.attempts, message.last_error) == (
        "pending",
        1,
        "TimeoutError",
    )
    await outbox.drain(db_async, only_topics=[COPY], now=utc_now() + timedelta(hours=2))
    row = await _ok(await async_client.get(path, headers=headers))
    assert row["lines"][0]["file_id"] == str(message_id)


async def test_a_failing_store_leaves_the_order_with_photo_missing(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    store: FakeStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    w = await world(db_async, async_client)
    good = await _upload(
        db_async, w.org, w.owner, app="inspections", purpose="inspection-photo"
    )

    def broken(*_args: Any, **_kwargs: Any) -> bytes:
        raise RuntimeError("storage is down")

    monkeypatch.setattr(store, "get_object", broken)
    order = await _from_finding(db_async, w, uuid.uuid4().hex, photo_ids=[str(good)])
    # A failed delivery rolls back, which expires every loaded row.
    path, headers = f"{API}/orders/{order.id}", w.headers()
    later = utc_now()
    for attempt in range(outbox.MAX_ATTEMPTS):
        row = await _ok(await async_client.get(path, headers=headers))
        assert row["lines"][0]["photo_missing"] is False, attempt
        later += timedelta(hours=2)
        await outbox.drain(db_async, only_topics=[COPY], now=later)
    row = await _ok(await async_client.get(path, headers=headers))
    assert row["status"] == "open"
    assert row["lines"][0]["photo_missing"] is True
    assert row["lines"][0]["file_id"] is None


async def test_a_copy_given_up_leaves_no_object(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    store: FakeStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    w = await world(db_async, async_client)
    _, message_id = await _one_photo(db_async, w, store)
    write = store.put_object

    def stored_then_lost(key: str, data: bytes, **more: Any) -> None:
        write(key, data, **more)
        raise RuntimeError("the answer was lost")

    topics = [COPY, photos.DISCARD_TOPIC]
    now = utc_now()

    async def give_up() -> None:
        nonlocal now
        for _ in range(outbox.MAX_ATTEMPTS):
            now += timedelta(hours=2)
            await outbox.drain(db_async, only_topics=[COPY], now=now)

    async def retry() -> None:
        row = await db_async.get(outbox.Outbox, message_id, populate_existing=True)
        assert row is not None
        assert row.status == "dead"
        outbox.rearm(row, now)
        await db_async.commit()

    with monkeypatch.context() as failing:
        failing.setattr(store, "put_object", stored_then_lost)
        await give_up()
        # Not at once: a call that was given up may still be writing.
        await outbox.drain(db_async, only_topics=topics, now=utc_now())
        assert len(store.objects) == 1
        # Waiting to be copied again: its object is not touched.
        await retry()
        await outbox.drain(db_async, only_topics=[photos.DISCARD_TOPIC], now=now)
        assert len(store.objects) == 1
        await give_up()
        await outbox.drain(db_async, only_topics=topics, now=now)
        assert store.objects == {}
    # An operator's retry works afterwards, and what it wrote stays.
    await retry()
    await outbox.drain(db_async, only_topics=topics, now=now)
    assert len(store.objects) == 1
    copy = await db_async.get(OrgUpload, message_id)
    assert copy is not None
    await uploads.discard_copy(
        db_async, message_id, organisation_id=w.org, purpose=photos.PURPOSE
    )
    assert set(store.objects) == {copy.object_key}


@pytest.mark.parametrize("ended", ["hidden", "refused"])
async def test_a_later_try_without_a_copy_removes_what_an_earlier_one_wrote(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    store: FakeStore,
    monkeypatch: pytest.MonkeyPatch,
    ended: str,
) -> None:
    w = await world(db_async, async_client)
    officer = w.owner.id
    order_id, message_id = await _one_photo(db_async, w, store)
    write = store.put_object

    def stored_then_lost(key: str, data: bytes, **more: Any) -> None:
        write(key, data, **more)
        raise RuntimeError("the answer was lost")

    with monkeypatch.context() as failing:
        failing.setattr(store, "put_object", stored_then_lost)
        await outbox.drain(db_async, only_topics=[COPY])
    assert len(store.objects) == 1
    line = await db_async.scalar(
        select(WorkOrderLine).where(WorkOrderLine.order_id == order_id)
    )
    assert line is not None
    if ended == "hidden":
        await service.hide_line(
            db_async, w.org, order_id, line.id, officer, "Wrong photo"
        )
    else:
        source = await db_async.get(OrgUpload, line.source_file_id)
        assert source is not None
        source.status = "pending"
    await db_async.commit()
    later = utc_now() + timedelta(hours=2)
    await outbox.drain(db_async, only_topics=[COPY], now=later)
    copy = await db_async.get(outbox.Outbox, message_id, populate_existing=True)
    assert copy is not None
    assert copy.status == "done"
    assert len(store.objects) == 1
    await outbox.drain(db_async, only_topics=[photos.DISCARD_TOPIC], now=later)
    assert store.objects == {}


async def test_a_clean_up_that_storage_refuses_is_tried_again_later(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    store: FakeStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    w = await world(db_async, async_client)
    _, message_id = await _one_photo(db_async, w, store)
    # Retention has deleted the message of the copy: nobody can start it again.
    copy = await db_async.get(outbox.Outbox, message_id)
    assert copy is not None
    await db_async.delete(copy)
    _, key = uploads.object_key(
        w.org, "workorders", photos.PURPOSE, "jpg", upload_id=message_id
    )
    store.put_object(key, b"x")
    await outbox.enqueue(
        db_async,
        topic=photos.DISCARD_TOPIC,
        organisation_id=w.org,
        dedupe_key=str(message_id),
        payload={"copy_id": str(message_id), "next_days": 1},
    )
    await db_async.commit()

    def down(_key: str) -> None:
        raise RuntimeError("storage is down")

    now = utc_now()
    with monkeypatch.context() as failing:
        failing.setattr(store, "delete_object", down)
        for _ in range(outbox.MAX_ATTEMPTS):
            now += timedelta(hours=2)
            await outbox.drain(db_async, only_topics=[photos.DISCARD_TOPIC], now=now)
    assert set(store.objects) == {key}
    again = await db_async.scalar(
        select(outbox.Outbox).where(
            outbox.Outbox.topic == photos.DISCARD_TOPIC,
            outbox.Outbox.organisation_id == w.org,
            outbox.Outbox.status == "pending",
        )
    )
    assert again is not None
    assert again.payload["next_days"] == 2
    now += timedelta(days=2)
    await outbox.drain(db_async, only_topics=[photos.DISCARD_TOPIC], now=now)
    assert store.objects == {}


async def test_a_copy_cut_off_by_the_end_of_the_run_is_tried_again(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    store: FakeStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    w = await world(db_async, async_client)
    order_id, message_id = await _one_photo(db_async, w, store)
    reading, finish = threading.Event(), threading.Event()

    def slow(_key: str) -> bytes | None:
        reading.set()
        finish.wait(20)
        return None

    async def run() -> None:
        async with async_session_factory() as session:
            await outbox.drain(session, only_topics=[COPY])

    with monkeypatch.context() as cut:
        cut.setattr(store, "get_object", slow)
        try:
            # The worker ends a job over its time by cancelling it.
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(run(), timeout=2)
            assert reading.is_set()
            assert not finish.is_set()
        finally:
            finish.set()
    row = await db_async.scalar(
        select(outbox.Outbox)
        .where(outbox.Outbox.id == message_id)
        .with_for_update(nowait=True)
        .execution_options(populate_existing=True)
    )
    assert row is not None
    assert (row.status, row.attempts) == ("pending", 0)
    line = await db_async.scalar(
        select(WorkOrderLine)
        .where(WorkOrderLine.order_id == order_id)
        .with_for_update(nowait=True)
        .execution_options(populate_existing=True)
    )
    assert line is not None
    assert (line.file_id, line.photo_missing) == (None, False)
    await db_async.commit()
    await outbox.drain(db_async, only_topics=[COPY])
    await db_async.refresh(line)
    assert line.file_id == message_id


# --- W7: a solved finding closes its order ----------------------------------------------------


class Solved(BaseModel):
    organisation_id: str
    finding_id: str
    order_id: str | None = None
    order_version: int | None = None
    solved_by: uuid.UUID


@pytest.fixture
def solved_event(monkeypatch: pytest.MonkeyPatch) -> str:
    """A stand-in for the event until the inspections module is in the same tree."""
    reader = "solvedspy"
    found = EventCatalogue.from_domains(
        (
            Domain(
                name=DOMAIN.name,
                events=DOMAIN.events,
            ),
            Domain(
                name="inspections",
                events=(EventDef(SOLVED, f"{__name__}:Solved"),),
            ),
            Domain(
                name=reader,
                consumes=(
                    EventConsumer(
                        SOLVED, "src.workorders.event_handlers:finding_solved"
                    ),
                ),
            ),
        )
    )
    monkeypatch.setattr(integration_events, "catalogue", lambda: found)
    integration_events.install(found)
    return f"event:{reader}:{SOLVED}"


async def test_a_solved_finding_closes_done_work_by_the_same_rule(
    async_client: httpx.AsyncClient, db_async: AsyncSession, solved_event: str
) -> None:
    w = await world(db_async, async_client)

    async def solve(finding: str, person: uuid.UUID, version: int = 4) -> None:
        await integration_events.publish(
            db_async,
            publisher="inspections",
            event=SOLVED,
            data=Solved(
                organisation_id=w.org,
                finding_id=finding,
                order_id=order.id,
                order_version=version,
                solved_by=person,
            ),
            key=uuid.uuid4().hex,
            organisation_id=w.org,
        )
        await db_async.commit()
        await outbox.drain(db_async, only_topics=[solved_event])

    finding = uuid.uuid4().hex
    order = await _from_finding(db_async, w, finding)
    # Not begun yet: only a note.
    await solve(finding, w.manager.id)
    row = await _get(async_client, w, f"orders/{order.id}")
    assert (row["status"], row["history"][-1]["what"]) == ("open", "finding_solved")
    url = await _assigned(async_client, w, order.id)
    for version, action in ((2, "start"), (3, "complete")):
        await _ok(
            await post(
                async_client,
                f"{url}/{action}",
                headers=w.headers(w.officer),
                json={"version": version},
            )
        )
    # Whoever repaired it does not close it this way either.
    await solve(finding, w.officer.id)
    row = await _get(async_client, w, f"orders/{order.id}")
    assert row["status"] == "done"
    # The check was of an earlier version of the work.
    await solve(finding, w.manager.id, version=2)
    row = await _get(async_client, w, f"orders/{order.id}")
    assert (row["status"], row["version"]) == ("done", 4)
    await solve(finding, w.manager.id)
    row = await _get(async_client, w, f"orders/{order.id}")
    assert (row["status"], row["closed_by"]) == ("closed", str(w.manager.id))
    assert [entry["what"] for entry in row["history"]][-2:] == [
        "finding_solved",
        "closed",
    ]
    # A finding nobody made an order for changes nothing.
    await solve(uuid.uuid4().hex, w.manager.id)
