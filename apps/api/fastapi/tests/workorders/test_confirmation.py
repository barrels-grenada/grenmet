"""Repeated presses, who confirms a repair, corrections, names and hidden lines."""

import asyncio
import importlib.util
import json
import uuid
from datetime import timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.audit.models import AuditEntry
from src.idempotency import IdempotencyKey
from src.organisations import service as organisations
from src.utils.datetime import utc_now
from src.workorders.models import WorkOrder
from tests.workorders.conftest import SECOND_TOPIC, TOPIC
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


async def _ok(res: httpx.Response) -> dict[str, Any]:
    assert res.status_code in (200, 201), res.text
    data: dict[str, Any] = res.json()
    return data


async def _done(
    client: httpx.AsyncClient, w: World, **order: Any
) -> tuple[str, dict[str, Any]]:
    """An order the officer has completed, with its checklist ticked (if any)."""
    row = await create(client, w, "orders", **ORDER, **order)
    url = f"{API}/orders/{row['id']}"
    officer = w.headers(w.officer)
    row = await _ok(
        await client.patch(
            url,
            headers=w.headers(),
            json={"version": 1, "assigned_to": str(w.officer.id)},
        )
    )
    row = await _ok(
        await post(
            client, f"{url}/start", headers=officer, json={"version": row["version"]}
        )
    )
    for check in row["checks"]:
        row = await _ok(
            await tick(client, f"{url}/checks/{check['id']}", headers=officer)
        )
    row = await _ok(
        await post(
            client, f"{url}/complete", headers=officer, json={"version": row["version"]}
        )
    )
    return url, row


# --- 1. a repeated press ------------------------------------------------------------


async def test_a_repeated_press_reports_one_order(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    h = w.headers(w.reporter) | {"Idempotency-Key": "press-1"}
    first = await post(async_client, f"{API}/orders", headers=h, json=ORDER)
    again = await post(async_client, f"{API}/orders", headers=h, json=ORDER)
    assert (first.status_code, again.status_code) == (201, 201)
    assert again.json() == first.json()
    assert again.headers["Idempotency-Replayed"] == "true"
    other = await post(
        async_client, f"{API}/orders", headers=h, json={**ORDER, "title": "Other"}
    )
    assert other.status_code == 409
    page = await async_client.get(f"{API}/orders", headers=w.headers())
    assert page.json()["count"] == 1


async def test_an_order_post_without_a_key_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    res = await async_client.post(f"{API}/orders", headers=w.headers(), json=ORDER)
    assert res.status_code == 400


async def test_a_repeated_press_is_answered_before_the_version_is_looked_at(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    order = await create(async_client, w, "orders", **ORDER)
    url = f"{API}/orders/{order['id']}"
    await _ok(
        await async_client.patch(
            url, headers=w.headers(), json={"version": 1, "team": "Electrical"}
        )
    )
    h = w.headers(w.officer) | {"Idempotency-Key": "press-1"}
    results = await asyncio.gather(
        *(
            post(async_client, f"{url}/start", headers=h, json={"version": 2})
            for _ in range(2)
        )
    )
    assert [r.status_code for r in results] == [200, 200]
    assert {(r.json()["status"], r.json()["version"]) for r in results} == {
        ("in_progress", 3)
    }
    # The key belongs to this person: the same words from somebody else are a new press.
    theirs = w.headers() | {"Idempotency-Key": "press-1"}
    stale = await post(
        async_client, f"{url}/start", headers=theirs, json={"version": 2}
    )
    assert stale.status_code == 409


async def test_a_line_needs_no_version_and_does_not_raise_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    order = await create(async_client, w, "orders", **ORDER)
    url = f"{API}/orders/{order['id']}/comments"
    h = w.headers(w.officer) | {"Idempotency-Key": "press-1"}
    for _ in range(2):
        row = await _ok(await post(async_client, url, headers=h, json={"text": "Seen"}))
    assert [line["text"] for line in row["lines"]] == ["Seen"]
    assert row["version"] == 1


# --- 2 to 4. who confirms, reopening, sending back, changing who has it ---------------


async def test_the_person_who_completed_cannot_confirm(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    order = await create(async_client, w, "orders", **ORDER)
    url = f"{API}/orders/{order['id']}"
    await _ok(
        await async_client.patch(
            url, headers=w.headers(), json={"version": 1, "team": "Electrical"}
        )
    )
    for version, action in ((2, "start"), (3, "complete")):
        row = await _ok(
            await post(
                async_client,
                f"{url}/{action}",
                headers=w.headers(),
                json={"version": version},
            )
        )
    assert row["completed_by"] == str(w.manager.id)
    assert row["completed_at"]
    refused = await post(
        async_client, f"{url}/close", headers=w.headers(), json={"version": 4}
    )
    assert refused.status_code == 403
    assert refused.json()["code"] == "completed_by_you"
    assert (await async_client.get(url, headers=w.headers())).json()["status"] == "done"


async def test_an_owner_cannot_confirm_what_they_completed(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """The rule is about the person: holding every key by position changes nothing."""
    w = await world(db_async, async_client)
    owner = w.headers(w.owner)
    order = await _ok(
        await post(async_client, f"{API}/orders", headers=owner, json=ORDER)
    )
    url = f"{API}/orders/{order['id']}"
    await _ok(
        await async_client.patch(
            url, headers=owner, json={"version": 1, "assigned_to": str(w.owner.id)}
        )
    )
    for version, action in ((2, "start"), (3, "complete")):
        await _ok(
            await post(
                async_client,
                f"{url}/{action}",
                headers=owner,
                json={"version": version},
            )
        )
    refused = await post(
        async_client, f"{url}/close", headers=owner, json={"version": 4}
    )
    assert refused.status_code == 403
    assert refused.json()["code"] == "completed_by_you"
    closed = await post(
        async_client, f"{url}/close", headers=w.headers(), json={"version": 4}
    )
    assert closed.status_code == 200


async def test_somebody_else_confirms_and_reopening_clears_the_ticks(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    template = await create(async_client, w, "templates", **TEMPLATE)
    url, row = await _done(async_client, w, template_id=template["id"])
    assert row["checks"][0]["done_at"]
    closed = await _ok(
        await post(
            async_client,
            f"{url}/close",
            headers=w.headers(),
            json={"version": row["version"]},
        )
    )
    assert closed["completed_by"] == str(w.officer.id)
    assert closed["closed_by"] == str(w.manager.id)
    assert closed["closed_at"]
    opened = await _ok(
        await post(
            async_client,
            f"{url}/reopen",
            headers=w.headers(),
            json={"version": closed["version"]},
        )
    )
    [check] = opened["checks"]
    assert (check["done_by"], check["done_at"]) == (None, None)
    assert opened["completed_by"] is opened["closed_by"] is None
    history = await db_async.scalars(
        select(AuditEntry).where(
            AuditEntry.record_type == "work_order_check",
            AuditEntry.record_id == check["id"],
        )
    )
    assert any(
        change["field"] == "done_by"
        and change["old"] == str(w.officer.id)
        and change["new"] is None
        for entry in history
        for change in entry.changes
    )

    # A phone without signal sends the tick it made before the order was closed.
    assert (row["opening"], opened["opening"]) == (1, 2)
    path = f"{url}/checks/{check['id']}"
    officer = w.headers(w.officer)
    late = await tick(async_client, path, headers=officer, opening=1)
    assert late.status_code == 409
    now = await _ok(await tick(async_client, path, headers=officer, opening=2))
    assert now["checks"][0]["done_by"] == str(w.officer.id)
    # Setting what is set already changes nothing, whichever opening it names.
    again = await _ok(await tick(async_client, path, headers=officer, opening=1))
    assert again["checks"] == now["checks"]


async def test_a_phone_with_a_slow_clock_ticks_an_order_that_was_opened_again(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    template = await create(async_client, w, "templates", **TEMPLATE)
    url, row = await _done(async_client, w, template_id=template["id"])
    before = row["opening"]
    for step in ("close", "reopen"):
        row = await _ok(
            await post(
                async_client,
                f"{url}/{step}",
                headers=w.headers(),
                json={"version": row["version"]},
            )
        )
    slow = utc_now().replace(microsecond=0) - timedelta(hours=1)

    async def sent(done: bool, opening: int | None, minutes: int) -> bool | None:
        """Whether the item is done now; ``None`` when the change was refused."""
        body: dict[str, Any] = {} if opening is None else {"opening": opening}
        answer = await tick(
            async_client,
            f"{url}/checks/{row['checks'][0]['id']}",
            headers=w.headers(w.officer),
            done=done,
            occurred_at=(slow + timedelta(minutes=minutes)).isoformat() + "Z",
            **body,
        )
        if answer.status_code == 409:
            return None
        [check] = (await _ok(answer))["checks"]
        return check["done_by"] is not None

    # Set before the order was opened again, and delivered after it.
    assert await sent(True, before, 1) is None
    # Without the opening only the clock can tell, and this one is an hour slow.
    assert await sent(True, None, 2) is False
    assert await sent(True, row["opening"], 3) is True
    # From before, and set already: nothing changes, its later time does not count.
    assert await sent(True, before, 9) is True
    # Among the changes made since then the newest counts.
    assert await sent(False, row["opening"], 2) is True
    assert await sent(False, row["opening"], 4) is False


async def test_done_work_goes_back_with_the_close_key_and_a_reason(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    url, row = await _done(async_client, w)
    version = {"version": row["version"]}
    officer = w.headers(w.officer)
    body = {**version, "reason": "Cover is loose"}
    own = await post(async_client, f"{url}/resume", headers=officer, json=body)
    assert own.status_code == 403
    # The start key alone must not undo "done".
    start = await post(async_client, f"{url}/start", headers=officer, json=version)
    assert start.status_code == 409
    silent = await post(
        async_client, f"{url}/resume", headers=w.headers(), json=version
    )
    assert silent.status_code == 422
    back = await _ok(
        await post(async_client, f"{url}/resume", headers=w.headers(), json=body)
    )
    assert back["status"] == "in_progress"
    assert back["completed_by"] is None
    assert back["assigned_to"] == str(w.officer.id)
    assert [(line["text"], line["returned"]) for line in back["lines"]] == [
        ("Cover is loose", True)
    ]
    twice = await post(
        async_client,
        f"{url}/resume",
        headers=w.headers(),
        json={"version": back["version"], "reason": "Again"},
    )
    assert twice.status_code == 409


async def test_who_has_the_work_can_change_while_it_runs_or_waits(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    order = await create(async_client, w, "orders", **ORDER)
    url = f"{API}/orders/{order['id']}"

    async def give(version: int, **to: Any) -> dict[str, Any]:
        return await _ok(
            await async_client.patch(
                url, headers=w.headers(), json={"version": version, **to}
            )
        )

    await give(1, team="Electrical")
    await _ok(
        await post(
            async_client, f"{url}/start", headers=w.headers(), json={"version": 2}
        )
    )
    row = await give(3, assigned_to=str(w.officer.id))
    assert (row["status"], row["team"]) == ("in_progress", None)
    paused = await _ok(
        await post(
            async_client,
            f"{url}/pause",
            headers=w.headers(),
            json={
                "version": 4,
                "reason": "Part ordered",
                "waiting_until": "2027-01-20",
            },
        )
    )
    assert (paused["waiting_reason"], paused["waiting_until"]) == (
        "Part ordered",
        "2027-01-20",
    )
    row = await give(5, team="Civil")
    assert (row["status"], row["team"]) == ("waiting", "Civil")
    assert row["waiting_reason"] == "Part ordered"
    resumed = await _ok(
        await post(
            async_client, f"{url}/start", headers=w.headers(), json={"version": 6}
        )
    )
    assert (resumed["waiting_reason"], resumed["waiting_until"]) == (None, None)


# --- 5. names ---------------------------------------------------------------------


async def test_names_stand_beside_the_ids(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    for user, name in ((w.manager, "Ada"), (w.officer, "Ben")):
        user.first_name, user.last_name = name, "Joseph"
    await db_async.commit()
    template = await create(async_client, w, "templates", **TEMPLATE)
    url, row = await _done(async_client, w, template_id=template["id"])
    assert row["requested_by_name"] == "Ada Joseph"
    assert row["assigned_to_name"] == row["completed_by_name"] == "Ben Joseph"
    assert row["checks"][0]["done_by_name"] == "Ben Joseph"
    noted = await _ok(
        await post(
            async_client,
            f"{url}/comments",
            headers=w.headers(),
            json={"text": "Looks good"},
        )
    )
    assert noted["lines"][0]["author_name"] == "Ada Joseph"
    page = (await async_client.get(f"{API}/orders", headers=w.headers())).json()
    assert page["data"][0]["assigned_to_name"] == "Ben Joseph"


async def test_the_people_list_has_names_only_and_needs_the_assign_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    a, b = await world(db_async, async_client), await world(db_async, async_client)
    url = f"{API}/assignees"
    page = await _ok(await async_client.get(url, headers=a.headers()))
    ids = {str(u.id) for u in (a.owner, a.manager, a.officer, a.reporter)}
    assert {person["user_id"] for person in page["data"]} == ids
    assert all(set(person) == {"user_id", "name"} for person in page["data"])
    assert str(b.officer.id) not in ids
    refused = await async_client.get(url, headers=a.headers(a.officer))
    assert refused.status_code == 403


# --- 6. hiding a line ----------------------------------------------------------------


async def test_a_manager_hides_a_line_and_its_photo_even_when_closed(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.storage import service as storage
    from tests.incidents.test_attachments_and_links import _upload
    from tests.storage.test_uploads import FakeStore

    monkeypatch.setattr(storage, "storage_service", FakeStore())
    w = await world(db_async, async_client)
    url, row = await _done(async_client, w)
    officer = w.headers(w.officer)
    file_id = await _upload(
        db_async, w.org, w.officer, app="workorders", purpose="workorder-photo"
    )
    comment = {"text": "Call Mr Visitor"}
    for path, body in (
        ("comments", comment),
        ("attachments", {"file_id": str(file_id)}),
    ):
        noted = await _ok(
            await post(
                async_client,
                f"{url}/{path}",
                headers=officer | {"Idempotency-Key": path},
                json=body,
            )
        )
    await _ok(
        await post(
            async_client,
            f"{url}/close",
            headers=w.headers(),
            json={"version": row["version"]},
        )
    )
    read = f"/api/v1/storage/files/{file_id}"
    assert (await async_client.get(read, headers=officer)).status_code == 200
    reason = {"reason": "Names a visitor"}
    for line in noted["lines"]:
        hide = f"{url}/lines/{line['id']}/hide"
        assert (
            await post(async_client, hide, headers=officer, json=reason)
        ).status_code == 403
        hidden = await _ok(
            await post(async_client, hide, headers=w.headers(), json=reason)
        )
        again = await post(async_client, hide, headers=w.headers(), json=reason)
        assert again.status_code == 409
    assert len(hidden["lines"]) == 2
    for line in hidden["lines"]:
        assert (line["text"], line["file_id"]) == (None, None)
        assert line["hidden_at"]
        assert line["hidden_by"] == str(w.manager.id)
        assert line["hidden_reason"] == "Names a visitor"
    for reader in (officer, w.headers()):
        assert (await async_client.get(read, headers=reader)).status_code == 404
    other = await create(async_client, w, "orders", **ORDER)
    attached = await post(
        async_client,
        f"{API}/orders/{other['id']}/attachments",
        headers=officer,
        json={"file_id": str(file_id)},
    )
    assert attached.status_code == 409
    # The first press replayed: it must not bring the words back.
    replay = await post(
        async_client,
        f"{url}/comments",
        headers=officer | {"Idempotency-Key": "comments"},
        json=comment,
    )
    assert replay.status_code == 200
    assert "Visitor" not in str([line["text"] for line in replay.json()["lines"]])
    stored = await db_async.scalars(
        select(IdempotencyKey.response).where(
            IdempotencyKey.organisation_id == w.org,
            IdempotencyKey.scope.not_like("%:new"),
        )
    )
    assert all(set(answer or {}) == {"order_id"} for answer in stored)
    entries = await db_async.scalars(
        select(AuditEntry).where(
            AuditEntry.entity_id == w.org, AuditEntry.record_type == "work_order_line"
        )
    )
    changes = str([entry.changes for entry in entries])
    assert "hidden_by" in changes
    assert "isitor" not in changes


# --- 7. what the source hears --------------------------------------------------------


async def test_the_source_hears_a_refusal_when_the_product_is_off(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    source_id = uuid.uuid4().hex

    async def ask() -> None:
        await outbox.enqueue(
            db_async,
            topic="workorders.open",
            organisation_id=w.org,
            dedupe_key=uuid.uuid4().hex,
            payload={
                "organisation_id": w.org,
                "source_kind": "inspections.finding",
                "source_id": source_id,
                "title": "Cracked sign",
                "description": "",
                "place": None,
                "priority": "high",
            },
        )
        await db_async.commit()
        await outbox.drain(db_async, only_topics=["workorders.open"])

    async def heard() -> list[dict[str, Any]]:
        rows = await db_async.scalars(
            select(outbox.Outbox)
            .where(
                outbox.Outbox.organisation_id == w.org,
                outbox.Outbox.topic == TOPIC,
            )
            .order_by(outbox.Outbox.created_at)
        )
        return [row.payload["data"] for row in rows]

    for enabled in (False, True):
        await organisations.set_app_enabled(
            db_async, organisation_id=w.org, app_key="workorders", enabled=enabled
        )
        await db_async.commit()
        await ask()
    order = await db_async.scalar(
        select(WorkOrder).where(WorkOrder.source_id == source_id)
    )
    assert order is not None
    source = {
        "organisation_id": w.org,
        "source_kind": "inspections.finding",
        "source_id": source_id,
        "request_id": None,
        "repaired_by": None,
        "assigned_to": None,
        "team": None,
        "repaired_at": None,
        "completions": [],
    }
    assert await heard() == [
        {
            **source,
            "order_id": None,
            "order_number": None,
            "status": "refused",
            "version": None,
            "reason": "product_off",
        },
        {
            **source,
            "order_id": order.id,
            "order_number": order.number,
            "status": "open",
            "version": 1,
            "reason": None,
        },
    ]


EXAMPLES: dict[str, dict[str, Any]] = json.loads(
    (Path(__file__).parent / "inspections_messages.json").read_text()
)


async def _heard(db: AsyncSession, org: str) -> dict[uuid.UUID, dict[str, Any]]:
    rows = await db.scalars(
        select(outbox.Outbox).where(
            outbox.Outbox.organisation_id == org,
            outbox.Outbox.topic == TOPIC,
        )
    )
    return {row.id: row.payload["data"] for row in rows}


async def _request(
    db: AsyncSession,
    w: World,
    source_id: str,
    request_id: str | None,
    *,
    number: int | None = None,
) -> dict[str, Any] | None:
    """Send the message of inspections; what the source hears because of it, if any."""
    before = await _heard(db, w.org)
    payload = {**EXAMPLES["open"], "organisation_id": w.org, "source_id": source_id}
    payload["request_id"] = request_id
    payload["request_number"] = number
    if request_id is None:
        del payload["request_id"]
    await outbox.enqueue(
        db,
        topic="workorders.open",
        organisation_id=w.org,
        dedupe_key=uuid.uuid4().hex,
        payload=payload,
    )
    await db.commit()
    await outbox.drain(db, only_topics=["workorders.open"])
    after = await _heard(db, w.org)
    new = [message for key, message in after.items() if key not in before]
    assert len(new) <= 1
    return new[0] if new else None


async def _switch(db: AsyncSession, w: World, enabled: bool) -> None:
    await organisations.set_app_enabled(
        db, organisation_id=w.org, app_key="workorders", enabled=enabled
    )
    await db.commit()


async def _to_closed(client: httpx.AsyncClient, w: World, url: str) -> None:
    await _ok(
        await client.patch(
            url, headers=w.headers(), json={"version": 1, "team": "Electrical"}
        )
    )
    for version, action, user in (
        (2, "start", w.officer),
        (3, "complete", w.officer),
        (4, "close", w.manager),
    ):
        await _ok(
            await post(
                client,
                f"{url}/{action}",
                headers=w.headers(user),
                json={"version": version},
            )
        )


async def test_the_messages_of_inspections_and_ours_stay_the_same(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """The examples follow docs/api/inspections-reference.md. Once that module is in
    the same tree, its own models have to accept them too."""
    w = await world(db_async, async_client)
    source = uuid.uuid4().hex
    opened = await _request(db_async, w, source, "r1")
    assert opened is not None
    url = f"{API}/orders/{opened['order_id']}"
    order = (await async_client.get(url, headers=w.headers())).json()
    assert order["title"] == EXAMPLES["open"]["title"]
    # The end of 31 January in Grenada.
    assert order["due_at"] == "2027-02-01T03:59:59Z"
    await _to_closed(async_client, w, url)
    second = await _request(db_async, w, source, "r2")
    assert second is not None
    await _ok(
        await post(
            async_client,
            f"{API}/orders/{second['order_id']}/cancel",
            headers=w.headers(),
            json={"version": 1, "reason": EXAMPLES["cancelled"]["reason"]},
        )
    )
    await _switch(db_async, w, False)
    await _request(db_async, w, source, "r3")
    said = {m["status"]: m for m in (await _heard(db_async, w.org)).values()}
    refs = {"organisation_id", "source_id", "order_id", "order_number"}
    for status in ("done", "closed", "cancelled", "refused"):
        example = EXAMPLES[status]
        assert set(said[status]) == set(example), status
        who = str(w.officer.id) if example["repaired_by"] else None
        assert said[status]["repaired_by"] == who, status
        when = said[status]["repaired_at"]
        assert (when is None) == (example["repaired_at"] is None), status
        done = said[status]["completions"]
        assert all(one.pop("recorded_at") for one in done), status
        assert done == ([{"by": who, "at": when}] if example["completions"] else [])
        for field in (
            set(example)
            - refs
            - {
                "repaired_by",
                "repaired_at",
                "completions",
            }
        ):
            assert said[status][field] == example[field], (status, field)
        for field in refs:
            assert (said[status][field] is None) == (example[field] is None), field
    if importlib.util.find_spec("src.inspections") is not None:
        theirs = importlib.import_module("src.inspections.messages")
        assert set(theirs.WorkOrderOpen.model_fields) == set(EXAMPLES["open"])


async def test_every_reader_hears_each_change_and_a_shared_request_id_hides_none(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Two organisations may choose the same request id: both hear their refusal."""
    for w in [await world(db_async, async_client) for _ in range(2)]:
        await _switch(db_async, w, False)
        assert await _request(db_async, w, "finding-1", "same-id") is not None
        readers = await db_async.scalars(
            select(outbox.Outbox.topic).where(
                outbox.Outbox.organisation_id == w.org,
                outbox.Outbox.topic.in_((TOPIC, SECOND_TOPIC)),
            )
        )
        assert set(readers) == {TOPIC, SECOND_TOPIC}


async def test_a_new_request_opens_a_new_order_only_when_the_last_one_ended(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    source = uuid.uuid4().hex
    first = await _request(db_async, w, source, "r1")
    assert first is not None
    assert (first["request_id"], first["status"], first["version"]) == ("r1", "open", 1)
    assert await _request(db_async, w, source, "r1") is None
    # While the order is unfinished, a newer request is answered with it.
    second = await _request(db_async, w, source, "r2")
    assert second == {**first, "request_id": "r2"}
    assert await _request(db_async, w, source, "r1") is None
    url = f"{API}/orders/{first['order_id']}/cancel"
    silent = await post(async_client, url, headers=w.headers(), json={"version": 1})
    assert silent.status_code == 422
    row = await _ok(
        await post(
            async_client,
            url,
            headers=w.headers(),
            json={"version": 1, "reason": "Asked twice"},
        )
    )
    assert row["cancel_reason"] == "Asked twice"
    [told] = [
        m
        for m in (await _heard(db_async, w.org)).values()
        if m["status"] == "cancelled"
    ]
    assert (told["request_id"], told["version"], told["reason"]) == (
        "r2",
        2,
        "Asked twice",
    )
    for repeat in ("r1", "r2", None):
        assert await _request(db_async, w, source, repeat) is None
    third = await _request(db_async, w, source, "r3")
    assert third is not None
    assert third["order_id"] != first["order_id"]
    assert (third["request_id"], third["status"]) == ("r3", "open")


async def test_a_refusal_names_its_request_and_the_next_request_opens(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    source = uuid.uuid4().hex
    await _switch(db_async, w, False)
    refused = await _request(db_async, w, source, "r1")
    assert refused is not None
    assert (refused["request_id"], refused["status"]) == ("r1", "refused")
    await _switch(db_async, w, True)
    assert await _request(db_async, w, source, "r1") is None
    opened = await _request(db_async, w, source, "r2")
    assert opened is not None
    assert (opened["request_id"], opened["status"]) == ("r2", "open")


async def test_a_closed_order_stays_closed_while_a_newer_one_is_open(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    source = uuid.uuid4().hex
    first = await _request(db_async, w, source, "r1")
    assert first is not None
    url = f"{API}/orders/{first['order_id']}"
    await _to_closed(async_client, w, url)
    newer = await _request(db_async, w, source, "r2")
    assert newer is not None
    res = await post(
        async_client, f"{url}/reopen", headers=w.headers(), json={"version": 5}
    )
    assert res.status_code == 409
    assert newer["order_number"] in res.json()["detail"]
    await _ok(
        await post(
            async_client,
            f"{API}/orders/{newer['order_id']}/cancel",
            headers=w.headers(),
            json={"version": 1, "reason": "Same fault"},
        )
    )
    row = await _ok(
        await post(
            async_client, f"{url}/reopen", headers=w.headers(), json={"version": 5}
        )
    )
    assert row["status"] == "open"


# --- the design list ------------------------------------------------------------------


async def test_a_manager_edits_title_priority_and_due_time(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    order = await create(async_client, w, "orders", **ORDER)
    url = f"{API}/orders/{order['id']}/details"
    change = {"version": 1, "due_at": "2027-01-05T08:00:00-04:00", "priority": "urgent"}
    refused = await async_client.patch(url, headers=w.headers(w.officer), json=change)
    assert refused.status_code == 403
    row = await _ok(await async_client.patch(url, headers=w.headers(), json=change))
    assert (row["title"], row["priority"], row["due_at"]) == (
        ORDER["title"],
        "urgent",
        "2027-01-05T12:00:00Z",
    )
    row = await _ok(
        await async_client.patch(
            url,
            headers=w.headers(),
            json={"version": 2, "due_at": None, "title": "New"},
        )
    )
    assert (row["title"], row["due_at"], row["version"]) == ("New", None, 3)
    for body in (
        {"version": 3},
        {"version": 3, "title": None},
        {"version": 3, "status": "done"},
    ):
        res = await async_client.patch(url, headers=w.headers(), json=body)
        assert res.status_code == 422, body
    stale = await async_client.patch(url, headers=w.headers(), json=change)
    assert stale.status_code == 409


async def test_the_list_filters_by_source_place_team_reporter_and_several_statuses(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    asset = await create(async_client, w, "assets", **ASSET)
    mine = await create(
        async_client,
        w,
        "orders",
        **ORDER,
        asset_id=asset["id"],
        place_kind="inspections.place",
        place_id="p1",
    )
    theirs = await _ok(
        await post(
            async_client,
            f"{API}/orders",
            headers=w.headers(w.officer),
            json={"title": "Clear drain", "place": "Gate 2"},
        )
    )
    await _ok(
        await async_client.patch(
            f"{API}/orders/{theirs['id']}",
            headers=w.headers(),
            json={"version": 1, "team": "Civil"},
        )
    )
    source = {"source_kind": "inspections.finding", "source_id": uuid.uuid4().hex}
    await outbox.enqueue(
        db_async,
        topic="workorders.open",
        organisation_id=w.org,
        dedupe_key=uuid.uuid4().hex,
        payload={
            **source,
            "organisation_id": w.org,
            "title": "Cracked sign",
            "description": "",
            "place": "Taxiway A",
            "priority": "high",
        },
    )
    await db_async.commit()
    await outbox.drain(db_async, only_topics=["workorders.open"])
    sent = await db_async.scalar(
        select(WorkOrder.id).where(WorkOrder.source_id == source["source_id"])
    )
    for params, expected in (
        ({"place": "stand 7"}, {mine["id"]}),
        ({"place_kind": "inspections.place", "place_id": "p1"}, {mine["id"]}),
        ({"team": "Civil"}, {theirs["id"]}),
        ({"reported_by_me": "true"}, {mine["id"]}),
        (source, {sent}),
        ({"asset_id": asset["id"], "status": ["open", "assigned"]}, {mine["id"]}),
        ({"status": ["open", "assigned"]}, {mine["id"], theirs["id"], sent}),
        ({"status": "assigned"}, {theirs["id"]}),
    ):
        page = await _ok(
            await async_client.get(f"{API}/orders", headers=w.headers(), params=params)
        )
        assert {row["id"] for row in page["data"]} == expected, params
        assert page["count"] == len(expected)


async def test_a_request_that_arrives_late_does_not_take_the_order_back(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """The second request is delivered first. The first one then changes nothing: the
    source listens to its newest request only."""
    w = await world(db_async, async_client)
    source = uuid.uuid4().hex
    newest = await _request(db_async, w, source, "r2", number=2)
    assert newest is not None
    for _ in range(2):
        assert await _request(db_async, w, source, "r1", number=1) is None
    url = f"{API}/orders/{newest['order_id']}"
    await _to_closed(async_client, w, url)
    said = (await _heard(db_async, w.org)).values()
    assert {m["request_id"] for m in said} == {"r2"}
    # Nor does it open an order of its own once the newer one has ended.
    assert await _request(db_async, w, source, "r0", number=1) is None
    third = await _request(db_async, w, source, "r3", number=3)
    assert third is not None
    assert (third["request_id"], third["status"]) == ("r3", "open")
