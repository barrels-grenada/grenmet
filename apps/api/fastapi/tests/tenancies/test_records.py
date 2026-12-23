import asyncio
import json
import logging
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events, outbox
from src.audit.models import AuditEntry
from src.auth import service as auth_service
from src.domain_manifest import Domain, EventConsumer
from src.notifications.models import Notification
from src.tenancies import reminders
from src.tenancies.register import DOMAIN as TENANCIES
from src.tenancies.register import KEY_HANDED_OUT, KEY_TAKEN_BACK
from src.utils.timezones import local_today
from tests.factories import make_user

from .support import API, KEY, TENANT, UNIT, Headers, active, post, world

pytestmark = pytest.mark.asyncio


async def signed_check(
    client: httpx.AsyncClient, h: Headers, lease_id: str, *, note: str, officer: str
) -> None:
    line = {"area": "Office", "item": "Door"}
    template = await post(client, h, "/templates", {"name": "Shop", "lines": [line]})
    check = await post(
        client,
        h,
        "/handovers",
        {"tenancy_id": lease_id, "kind": "move-in", "template_id": template["id"]},
    )
    path = "/handovers/" + check["id"]
    saved = await client.put(
        API + path,
        headers=h,
        json={"lines": [{**line, "condition": "Good", "note": note}]},
    )
    assert saved.status_code == 200, saved.text
    await post(
        client,
        h,
        path + "/confirm",
        {"officer": officer, "representative": "Representative two"},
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
    tenant = await post(async_client, h, "/tenants", {**TENANT, "contacts": [contact]})
    assert tenant["contacts"][0]["phone"] == contact["phone"]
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
    await signed_check(
        async_client, h, lease["id"], note="Private remark", officer="Private officer"
    )
    await post(
        async_client,
        h,
        "/items",
        {**KEY, "tenancy_id": lease["id"], "issued_to": "Private holder"},
    )
    await reminders.send_due(db_async, today=today)
    await db_async.commit()
    notice = await db_async.scalar(
        select(Notification).where(Notification.entity_id == lease["id"])
    )
    assert notice is not None
    update = await async_client.put(
        API + "/tenants/" + tenant["id"], headers=h, json={**TENANT, "contacts": []}
    )
    assert update.status_code == 200
    await post(async_client, h, f"/leases/{lease['id']}/notice")
    await post(
        async_client, h, f"/leases/{lease['id']}/end", {"reason": "Private reason"}
    )
    history = (
        await db_async.scalars(
            select(AuditEntry.changes).where(
                AuditEntry.organisation_id == org,
                AuditEntry.entity_type == "tenancies",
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
    )
    for value in (*contact.values(), *private):
        assert value not in json.dumps(list(history))
        assert value not in json.dumps(list(messages))
        assert value not in notice.title + notice.body
        assert value not in caplog.text
        assert value not in repr([vars(record) for record in caplog.records])


async def test_signatures_freeze_check_and_move_out_compares_the_same_lines(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    lease_id = await active(async_client, h)
    lines = [{"area": "Office", "item": "Door"}, {"area": "Store", "item": "Door"}]
    template = await post(
        async_client, h, "/templates", {"name": "Shop", "lines": lines}
    )
    body = {"tenancy_id": lease_id, "kind": "move-in", "template_id": template["id"]}
    check = await post(async_client, h, "/handovers", body)
    path = "/handovers/" + check["id"]
    sign = {"officer": "Officer one", "representative": "Representative two"}
    missing = await async_client.post(API + path + "/confirm", headers=h, json=sign)
    assert missing.status_code == 409
    readings = [{**line, "condition": "Good"} for line in lines]
    response = await async_client.put(API + path, headers=h, json={"lines": readings})
    assert response.status_code == 200
    signed = await post(async_client, h, path + "/confirm", sign)
    assert signed["signed_at"]
    readings[0]["condition"] = "Broken"
    locked = await async_client.put(API + path, headers=h, json={"lines": readings})
    assert locked.status_code == 409
    again = await async_client.post(API + path + "/confirm", headers=h, json=sign)
    assert again.status_code == 409
    move_out = await post(
        async_client, h, "/handovers", {"tenancy_id": lease_id, "kind": "move-out"}
    )
    path = "/handovers/" + move_out["id"]
    changed = await async_client.put(API + path, headers=h, json={"lines": readings})
    assert changed.status_code == 200
    result = await post(async_client, h, path + "/confirm", sign)
    assert result["lines"][0]["previous_condition"] == "Good"
    assert [line["changed"] for line in result["lines"]] == [True, False]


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


async def test_a_contacts_data_is_exported_and_goes_with_the_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    person = await make_user(db_async)
    stranger = await make_user(db_async, verified=False)
    h, other = await world(db_async), await world(db_async)
    contacts = [
        {"name": name, "role": "Director", "email": email.upper()}
        for name, email in (("Pat One", person.email), ("Sam Two", stranger.email))
    ]
    for headers in (h, other):
        await post(async_client, headers, "/tenants", {**TENANT, "contacts": contacts})
    tenants = (await async_client.get(API + "/tenants", headers=h)).json()["data"]
    unit = await post(async_client, h, "/units", UNIT)
    today = local_today()
    lease = await post(
        async_client,
        h,
        "/leases",
        {
            "unit_id": unit["id"],
            "tenant_id": tenants[0]["id"],
            "start_date": str(today),
            "end_date": str(today + timedelta(days=90)),
        },
    )
    await post(async_client, h, f"/leases/{lease['id']}/activate")
    await signed_check(async_client, h, lease["id"], note="Fine", officer="Pat One")
    await post(
        async_client,
        h,
        "/items",
        {**KEY, "tenancy_id": lease["id"], "issued_to": "pat one"},
    )
    lookup = {"email": person.email}
    found = (await post(async_client, h, "/people/export", lookup))["records"]
    assert [c["name"] for c in found[0]["contacts"]] == ["Pat One"]
    assert len(found) == len(found[0]["signed_handovers"]) == 1
    assert [item["number"] for item in found[0]["items"]] == ["K-1"]

    # An unverified address removes nobody; a verified one leaves every organisation.
    await auth_service.delete_user(session=db_async, user=stranger)
    await auth_service.delete_user(session=db_async, user=person)
    for headers in (h, other):
        page = await async_client.get(API + "/tenants", headers=headers)
        left = [c["name"] for c in page.json()["data"][0]["contacts"]]
        assert left == ["Sam Two"]
    gone = await post(async_client, h, "/people/export", lookup)
    assert gone == {"records": []}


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
