import asyncio
import json
import logging
import uuid
from collections.abc import Awaitable, Callable
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events, outbox
from src.audit.models import AuditEntry
from src.auth import service as auth_service
from src.auth.models import User
from src.domain_manifest import Domain, EventConsumer
from src.notifications.models import Notification
from src.organisations import service as organisations
from src.organisations.models import MembershipRole
from src.tenancies import reminders
from src.tenancies.models import Tenancy, TenancyDocument
from src.tenancies.register import DOMAIN as TENANCIES
from src.tenancies.register import KEY_HANDED_OUT, KEY_TAKEN_BACK
from src.utils.timezones import local_today
from tests.factories import make_user
from tests.organisations.support import headers_for

from .support import (
    API,
    KEY,
    NAMES,
    TENANT,
    UNIT,
    Headers,
    active,
    colleague,
    draft,
    grant,
    post,
    put,
    recorded,
    world,
)

MfaAdmin = Callable[[], Awaitable[tuple[User, dict[str, str]]]]

pytestmark = pytest.mark.asyncio


async def confirmed(
    client: httpx.AsyncClient,
    db: AsyncSession,
    h: Headers,
    lease_id: str,
    *,
    note: str = "Fine",
    officer: str = "Officer one",
) -> dict[str, Any]:
    """A move-in check recorded by one account and confirmed by another."""
    line = {"area": "Office", "item": "Door", "condition": "Good", "note": note}
    check = await recorded(client, h, lease_id, [line])
    other = await colleague(db, h, "handover-confirmer")
    return await post(
        client,
        other,
        f"/handovers/{check['id']}/confirm",
        {**NAMES, "officer": officer, "revision": 1},
    )


async def test_contacts_excluded_from_history_logs_and_messages(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO)
    h = await world(db_async)
    org = h["X-Barrels-Organisation"]
    contact = {
        "name": "Private marker",
        "role": "Private position",
        "email": "marker@example.org",
        "phone": "+10000000000",
    }
    tenant = await post(async_client, h, "/tenants", TENANT)
    contacts = f"/tenants/{tenant['id']}/contacts"
    saved = await put(async_client, h, contacts, {"revision": 1, "contacts": [contact]})
    assert saved["contacts"][0]["phone"] == contact["phone"]
    unit = await post(async_client, h, "/units", UNIT)
    today = local_today()
    lease = await post(
        async_client,
        h,
        "/leases",
        {
            "unit_id": unit["id"],
            "tenant_id": tenant["id"],
            "start_date": str(today),
            "end_date": str(today + timedelta(days=60)),
        },
    )
    await post(async_client, h, f"/leases/{lease['id']}/activate")
    await confirmed(
        async_client,
        db_async,
        h,
        lease["id"],
        note="Private remark",
        officer="Private officer",
    )
    item = await post(
        async_client,
        h,
        "/items",
        {**KEY, "tenancy_id": lease["id"], "issued_to": "Private holder"},
    )
    await post(async_client, h, f"/items/{item['id']}/lost", {"reason": "Private loss"})
    await reminders.send_due(db_async, org, today=today)
    await db_async.commit()
    notice = await db_async.scalar(
        select(Notification).where(Notification.entity_id == lease["id"])
    )
    assert notice is not None
    await put(async_client, h, contacts, {"revision": 2, "contacts": []})
    await post(async_client, h, f"/leases/{lease['id']}/notice")
    await post(
        async_client, h, f"/leases/{lease['id']}/end", {"reason": "Private reason"}
    )
    history = (
        await db_async.scalars(
            select(AuditEntry.changes).where(
                AuditEntry.organisation_id == org,
                AuditEntry.entity_type.startswith("tenancy_"),
            )
        )
    ).all()
    assert any(
        change["field"] == "contact_revision" for row in history for change in row
    )
    messages = (
        await db_async.scalars(
            select(outbox.Outbox.payload).where(outbox.Outbox.organisation_id == org)
        )
    ).all()
    private = (
        "Private remark",
        "Private officer",
        "Private holder",
        "Private reason",
        "Private loss",
    )
    for value in (*contact.values(), *private):
        assert value not in json.dumps(list(history))
        assert value not in json.dumps(list(messages))
        assert value not in notice.title + notice.body
        assert value not in caplog.text
        assert value not in repr([vars(record) for record in caplog.records])


async def test_a_confirmed_check_is_final_and_move_out_compares_the_same_lines(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    other = await colleague(db_async, h, "handover-confirmer")
    lease_id = await active(async_client, h)
    lines = [
        {"area": area, "item": "Door", "condition": "Good"}
        for area in ("Office", "Store")
    ]
    check = await recorded(async_client, h, lease_id, lines)
    path = "/handovers/" + check["id"]
    await post(async_client, other, path + "/confirm", {**NAMES, "revision": 1})
    lines[0]["condition"] = "Broken"
    locked = await async_client.put(
        API + path, headers=h, json={"revision": 1, "lines": lines}
    )
    assert locked.status_code == 409
    move_out = await post(
        async_client, h, "/handovers", {"tenancy_id": lease_id, "kind": "move-out"}
    )
    path = "/handovers/" + move_out["id"]
    empty = await async_client.post(
        API + path + "/confirm", headers=other, json={**NAMES, "revision": 1}
    )
    assert empty.status_code == 409
    assert "condition of every item" in empty.text
    await put(async_client, h, path, {"revision": 0, "lines": lines})
    result = await post(
        async_client, other, path + "/confirm", {**NAMES, "revision": 1}
    )
    assert result["lines"][0]["previous_condition"] == "Good"
    assert [line["changed"] for line in result["lines"]] == [True, False]


async def test_somebody_else_confirms_exactly_what_was_read(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    first, second = [
        await colleague(db_async, h, "handovers", "handover-confirmer")
        for _ in range(2)
    ]
    line = {"area": "Hall", "item": "Door", "condition": "Good"}
    check = await recorded(async_client, h, await active(async_client, h), [line])
    path = f"/handovers/{check['id']}"
    assert (check["revision"], check["confirmed_by"]) == (1, None)

    async def confirm(who: Headers, revision: int, **names: str) -> httpx.Response:
        return await async_client.post(
            API + path + "/confirm",
            headers=who,
            json={**NAMES, **names, "revision": revision},
        )

    own = await confirm(h, 1)
    assert own.status_code == 409
    assert "Ask a colleague" in own.text
    # Changed after the colleague opened it, by the colleague's own hand.
    changed = {"revision": 1, "lines": [{**line, "condition": "Broken"}]}
    saved = await put(async_client, first, path, changed)
    late = await async_client.put(API + path, headers=second, json=changed)
    assert late.status_code == 409
    assert "Load it again" in late.text
    assert (saved["revision"], saved["recorded_by"] == check["recorded_by"]) == (
        2,
        False,
    )
    stale = await confirm(h, 1)
    assert stale.status_code == 409
    assert "Read them again" in stale.text
    assert (await confirm(first, 2)).status_code == 409
    # One person in two spellings is still one person.
    same = await confirm(second, 2, officer="Pat  One", representative="pat one")
    assert same.status_code == 422
    together = await asyncio.gather(
        confirm(h, 2, officer="Pat \u00a0 One"), confirm(second, 2, officer="Sam Two")
    )
    assert sorted(answer.status_code for answer in together) == [200, 409]
    done = next(a.json() for a in together if a.status_code == 200)
    assert done["officer"] in {"Pat One", "Sam Two"}
    assert done["confirmed_by"] != done["recorded_by"]
    assert {"confirmed_by_name", "recorded_by_name"} <= set(done)
    listed = await async_client.get(
        API + f"/leases/{check['tenancy_id']}/handovers", headers=h
    )
    assert listed.json() == [done]
    # Each save left a row that says who, and nothing of what was written.
    rows = (
        await db_async.scalars(
            select(AuditEntry)
            .where(
                AuditEntry.entity_type == "tenancy_handover",
                AuditEntry.record_id == check["id"],
                AuditEntry.action == "update",
            )
            .order_by(AuditEntry.created_at)
        )
    ).all()
    saves = [
        (change["new"], str(row.actor_user_id))
        for row in rows
        for change in row.changes
        if change["field"] == "revision"
    ]
    assert saves == [(1, check["recorded_by"]), (2, saved["recorded_by"])]
    assert "Broken" not in json.dumps([row.changes for row in rows])


async def test_items_out_need_a_reason_and_can_be_returned_late(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    lease_id = await active(async_client, h)
    path = f"/leases/{lease_id}"
    item = await post(
        async_client,
        h,
        "/items",
        {
            "tenancy_id": lease_id,
            "kind": "equipment",
            "description": "Trolley",
            "quantity": 2,
            "issued_to": "Key holder",
        },
    )
    await post(async_client, h, path + "/notice")
    missing = await async_client.post(API + path + "/end", headers=h, json={})
    assert missing.status_code == 409
    ended = await post(
        async_client, h, path + "/end", {"reason": "Replacement ordered"}
    )
    assert ended["end_reason"] == "Replacement ordered"
    listing = API + path + "/items?outstanding=true"
    assert (await async_client.get(listing, headers=h)).json()["count"] == 1
    returned = await post(async_client, h, f"/items/{item['id']}/return")
    assert returned["returned_at"]
    assert (await async_client.get(listing, headers=h)).json()["count"] == 0


async def test_one_key_never_has_two_holders(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    lease_id = await active(async_client, h)
    body = {**KEY, "tenancy_id": lease_id}

    async def issue(**changes: object) -> httpx.Response:
        return await async_client.post(
            API + "/items", headers=h, json={**body, **changes}
        )

    together = await asyncio.gather(issue(issued_to="First"), issue(issued_to="Second"))
    assert sorted(r.status_code for r in together) == [201, 409]
    first = next(r.json() for r in together if r.status_code == 201)
    # Another spelling of the number is the same key.
    assert (await issue(number="k-1")).status_code == 409
    for changes in ({"number": None}, {"quantity": 2, "number": "K-2"}):
        assert (await issue(**changes)).status_code == 422
    back = f"/items/{first['id']}/return"
    returns = await asyncio.gather(
        *(async_client.post(API + back, headers=h) for _ in range(2))
    )
    assert sorted(r.status_code for r in returns) == [200, 409]
    again = await issue(issued_to="Third")
    assert again.status_code == 201
    listed = await async_client.get(API + f"/leases/{lease_id}/items", headers=h)
    # The first holder's line is history: closed once, and no route rewrites it.
    history = {row["id"]: row for row in listed.json()["data"]}
    assert history[first["id"]]["issued_to"] == first["issued_to"]
    assert history[first["id"]]["returned_at"]
    assert history[again.json()["id"]]["returned_at"] is None
    for method in ("PUT", "PATCH", "DELETE"):
        changed = await async_client.request(
            method, API + f"/items/{first['id']}", headers=h, json=body
        )
        assert changed.status_code in {404, 405}


async def test_a_persons_data_is_exported_and_goes_with_the_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin: MfaAdmin
) -> None:
    person = await make_user(db_async)
    stranger = await make_user(db_async, verified=False)
    h, other = await world(db_async), await world(db_async)
    exporter, strong = await mfa_admin()
    org = h["X-Barrels-Organisation"]
    await organisations.add_member(
        db_async, organisation_id=org, user_id=exporter.id, role=MembershipRole.MEMBER
    )
    await grant(db_async, org, exporter, "person-export")
    strong["X-Barrels-Organisation"] = org
    contacts = [
        {"name": name, "role": "Director", "email": email.upper()}
        for name, email in (("Pat  One", person.email), ("Sam Two", stranger.email))
    ]
    leases, forms = {}, {}
    for headers in (h, other):
        leases[headers["X-Barrels-Organisation"]] = await active(async_client, headers)
        page = await async_client.get(API + "/tenants", headers=headers)
        path = f"/tenants/{page.json()['data'][0]['id']}/contacts"
        forms[path] = headers
        saved = await put(
            async_client, headers, path, {"revision": 1, "contacts": contacts}
        )
        assert saved["revision"] == 2
    await confirmed(async_client, db_async, h, leases[org], officer="Pat One")
    held = {**KEY, "issued_to": "pat one"}
    for headers in (h, other):
        lease = leases[headers["X-Barrels-Organisation"]]
        await post(async_client, headers, "/items", {**held, "tenancy_id": lease})
    lookup = {"email": person.email}
    found = (await post(async_client, strong, "/people/export", lookup))["records"]
    assert [c["name"] for c in found[0]["contacts"]] == ["Pat One"]
    assert len(found) == len(found[0]["handovers"]) == len(found[0]["items"]) == 1

    # An unverified address removes nobody; a verified one leaves every organisation.
    await auth_service.delete_user(session=db_async, user=stranger)
    await auth_service.delete_user(session=db_async, user=person)
    for path, headers in forms.items():
        # The form opened before the deletion does not bring the person back.
        old = await async_client.put(
            API + path, headers=headers, json={"revision": 2, "contacts": contacts}
        )
        assert old.status_code == 409
        assert "Load them again" in old.text
        left = (await async_client.get(API + path, headers=headers)).json()
        assert [c["name"] for c in left["contacts"]] == ["Sam Two"]
        assert left["revision"] == 3
    gone = await post(async_client, strong, "/people/export", lookup)
    assert gone == {"records": []}
    # The names on what the organisation keeps are still found, in this one only.
    kept = await post(
        async_client, strong, "/people/export", {**lookup, "name": "PAT   one"}
    )
    assert len(kept["records"]) == 1
    record = kept["records"][0]
    assert (record["contacts"], len(record["handovers"])) == ([], 1)
    assert [item["number"] for item in record["items"]] == ["K-1"]


async def test_a_lost_key_is_not_a_returned_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    lease_id = await active(async_client, h)
    body = {**KEY, "tenancy_id": lease_id}
    item = await post(async_client, h, "/items", body)
    path = f"/items/{item['id']}"
    for wrong in ({}, {"reason": "  "}):
        refused = await async_client.post(API + path + "/lost", headers=h, json=wrong)
        assert refused.status_code == 422
    lost = await post(async_client, h, path + "/lost", {"reason": "Fell in the sea"})
    assert lost["lost_at"]
    assert (lost["returned_at"], lost["lost_reason"]) == (None, "Fell in the sea")
    twice = await async_client.post(
        API + path + "/lost", headers=h, json={"reason": "Again"}
    )
    assert twice.status_code == 409
    out = await async_client.get(
        API + f"/leases/{lease_id}/items?outstanding=true", headers=h
    )
    assert out.json()["count"] == 0
    # Somebody may still find it, so nobody gets another key with this number.
    taken = await async_client.post(API + "/items", headers=h, json=body)
    assert taken.status_code == 409
    assert "another number" in taken.text
    # It stops no closure, and a key that turns up is taken back.
    for step in ("notice", "end"):
        await post(async_client, h, f"/leases/{lease_id}/{step}", {})
    found = await post(async_client, h, path + "/return")
    assert found["returned_at"]
    assert found["lost_at"] == lost["lost_at"]
    late = await async_client.post(
        API + path + "/lost", headers=h, json={"reason": "Again"}
    )
    assert late.status_code == 409


@pytest.mark.parametrize("read", [True, False])
async def test_a_key_going_out_and_back_is_published_to_a_reader(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    read: bool,
) -> None:
    names = (KEY_HANDED_OUT, KEY_TAKEN_BACK)
    # The handler is never called here: publishing only needs the declaration.
    consumes = tuple(EventConsumer(name, "src.reader:handle") for name in names)
    reader = Domain(name="reader", consumes=consumes if read else ())
    known = integration_events.EventCatalogue.from_domains((TENANCIES, reader))
    monkeypatch.setattr(integration_events, "catalogue", lambda: known)
    h = await world(db_async)
    lease_id = await active(async_client, h)
    body = {**KEY, "tenancy_id": lease_id}
    first = await post(async_client, h, "/items", body)
    trolley = {**body, "kind": "equipment", "number": "T-1"}
    await post(async_client, h, "/items", trolley)
    twice = await async_client.post(API + "/items", headers=h, json=body)
    assert twice.status_code == 409
    await post(async_client, h, f"/items/{first['id']}/return")
    again = await async_client.post(API + f"/items/{first['id']}/return", headers=h)
    assert again.status_code == 409
    second = await post(async_client, h, "/items", body)
    # A lost key was not taken back.
    await post(async_client, h, f"/items/{second['id']}/lost", {"reason": "Unknown"})
    rows = await db_async.scalars(
        select(outbox.Outbox.payload).where(
            outbox.Outbox.organisation_id == h["X-Barrels-Organisation"],
            outbox.Outbox.topic.startswith("event:"),
        )
    )
    seen = sorted(
        (row["name"], row["data"]["item_id"], tuple(sorted(row["data"])))
        for row in rows
    )
    fields = ("item_id", "key_number", "tenancy_id")
    expected = sorted(
        (
            (KEY_HANDED_OUT, first["id"], fields),
            (KEY_TAKEN_BACK, first["id"], fields),
            (KEY_HANDED_OUT, second["id"], fields),
        )
    )
    assert seen == (expected if read else [])


async def test_a_lease_replay_shows_the_draft_until_the_person_can_read_leases(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    manager = await world(db_async)
    org = manager["X-Barrels-Organisation"]
    user = await make_user(db_async)
    await organisations.add_member(
        db_async, organisation_id=org, user_id=user.id, role=MembershipRole.MEMBER
    )
    await grant(db_async, org, user, "drafter")
    once = headers_for(user, org) | {"Idempotency-Key": str(uuid.uuid4())}
    body = await draft(async_client, manager)
    first = await post(async_client, once, "/leases", body)
    path = f"/leases/{first['id']}"
    await post(async_client, manager, path + "/activate")
    await post(async_client, manager, path + "/notice")
    ended = await post(async_client, manager, path + "/end", {"reason": "Moved out"})
    assert ended["end_reason"] == "Moved out"

    async def replay_as_drafter() -> dict[str, Any]:
        replay = await async_client.post(API + "/leases", headers=once, json=body)
        assert replay.status_code == 201
        assert replay.headers["Idempotency-Replayed"] == "true"
        result: dict[str, Any] = replay.json()
        return result

    assert await replay_as_drafter() == first
    await grant(db_async, org, user, "viewer")
    assert await replay_as_drafter() == ended


async def test_the_same_new_record_sent_twice_is_one_record(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    h = await world(db_async)
    lease = await draft(async_client, h)
    tenancy = (await post(async_client, h, "/leases", lease))["id"]
    await post(async_client, h, f"/leases/{tenancy}/activate")
    item = {
        "tenancy_id": tenancy,
        "kind": "equipment",
        "description": "Trolley",
        "issued_to": "Ann Lee",
        "quantity": 2,
    }
    once = {**h, "Idempotency-Key": str(uuid.uuid4())}
    for path, body, changed in (
        ("/leases", lease, {"notice_days": 7}),
        ("/items", item, {"quantity": 3}),
    ):
        first = await async_client.post(API + path, headers=once, json=body)
        again = await async_client.post(API + path, headers=once, json=body)
        assert (first.status_code, again.status_code) == (201, 201), again.text
        assert again.json() == first.json()
        other = await async_client.post(API + path, headers=once, json=body | changed)
        assert other.status_code == 409
        fresh = await async_client.post(API + path, headers=h, json=body)
        assert fresh.json()["id"] != first.json()["id"]


async def test_two_people_change_a_unit_and_a_company_at_once(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    h = await world(db_async)
    for path, body, field, other in (
        ("/units", UNIT, "place", "name"),
        ("/tenants", TENANT, "activity", "company_name"),
    ):
        row = f"{path}/{(await post(async_client, h, path, body))['id']}"
        await put(async_client, h, row, {**body, field: "First", "seen": body})
        late = await async_client.put(
            API + row, headers=h, json={**body, field: "Second", "seen": body}
        )
        assert late.status_code == 409
        assert "Nothing was saved" in late.json()["detail"]
        # Another field goes in, and what the first person wrote stays.
        saved = await put(async_client, h, row, {**body, other: "New", "seen": body})
        assert (saved[field], saved[other]) == ("First", "New")


async def test_base_client_can_edit_records_and_save_a_check(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    lease_id = await active(async_client, h)
    for path, body, field in (
        ("/units", {**UNIT, "code": "K2"}, "name"),
        ("/tenants", TENANT, "company_name"),
    ):
        row = f"{path}/{(await post(async_client, h, path, body))['id']}"
        saved = await put(async_client, h, row, {**body, field: "New"})
        assert saved[field] == "New"

    line = {"area": "Hall", "item": "Door", "condition": "Good"}
    check = await recorded(async_client, h, lease_id, [line])
    path = "/handovers/" + check["id"]
    new_line = {**line, "condition": "Worn"}
    saved = await put(async_client, h, path, {"lines": [new_line]})
    assert saved["lines"][0]["condition"] == "Worn"
    assert saved["revision"] == check["revision"] + 1
    refused = await async_client.put(
        API + path,
        headers=h,
        json={"revision": check["revision"], "lines": [line]},
    )
    assert refused.status_code == 409


async def test_the_list_says_whether_a_tenancy_is_insured(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    h = await world(db_async)
    lease_id = await active(async_client, h)

    async def insured() -> bool:
        listed = (await async_client.get(API + "/leases", headers=h)).json()["data"]
        one = (await async_client.get(f"{API}/leases/{lease_id}", headers=h)).json()
        assert [one["insured"]] == [row["insured"] for row in listed]
        return bool(one["insured"])

    assert await insured() is False
    lease = await db_async.get_one(Tenancy, uuid.UUID(lease_id))
    document = TenancyDocument(
        organisation_id=lease.organisation_id,
        tenancy_id=lease.id,
        file_id=uuid.uuid4(),
        kind="insurance",
        expiry_date=local_today(),
    )
    db_async.add(document)
    await db_async.commit()
    assert await insured() is True
    document.expiry_date = local_today() - timedelta(days=1)
    await db_async.commit()
    assert await insured() is False
