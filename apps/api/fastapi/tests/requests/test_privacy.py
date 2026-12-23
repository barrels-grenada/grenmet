"""Export, erasure, account deletion and removal after the retention period (#1892)."""

import json
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import service as auth_service
from src.notifications.models import OutboundEmail
from src.requests import privacy
from src.requests.models import FoundItem, RequestEvent, SenderRequest
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.requests.support import API, PAST, Desk, open_desk


async def _stored(db: AsyncSession, request_id: str) -> SenderRequest:
    row = await db.get(SenderRequest, request_id, populate_existing=True)
    assert row is not None
    return row


async def _assert_removed(db: AsyncSession, request_id: str) -> None:
    row = await _stored(db, request_id)
    assert (row.name, row.email, row.phone, row.details) == (None, None, None, None)
    assert row.contact_removed_at is not None
    texts = await db.scalars(
        select(RequestEvent.text).where(RequestEvent.request_id == request_id)
    )
    assert set(texts.all()) == {None}


async def _remove_expired(db: AsyncSession) -> None:
    while await privacy.remove_expired_batch(db, utc_now()):
        await db.commit()


async def _collected(desk: Desk, request_id: str) -> str:
    """A found item matched to the request and handed over."""
    owner = desk.owner_headers
    made = await desk.post(
        "/found-items",
        owner,
        {
            "category": "bag",
            "description": "Blue backpack",
            "found_on": PAST,
            "place_found": "Gate 2",
            "storage_place": "Shelf 4",
        },
    )
    item_id = str(made.json()["id"])
    await desk.post(f"/found-items/{item_id}/match", owner, {"request_id": request_id})
    given = await desk.post(
        f"/found-items/{item_id}/hand-over",
        owner,
        {"handed_over_to": "Jane Reader", "identity_checked": True},
    )
    assert given.status_code == 200, given.text
    return item_id


async def test_export_then_erase_one_person(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    address = "export-me@example.com"
    request_id = await desk.request_id("lost_property", email=address)
    bystander = await desk.request_id("feedback")
    note = {"text": "Jane called twice"}
    await desk.post(f"/requests/{request_id}/notes", desk.owner_headers, note)
    item_id = await _collected(desk, request_id)
    keeper = await desk.member("requests-privacy")
    body = {"email": address.upper()}

    exported = await desk.post("/people/export", keeper, body)
    [record] = exported.json()["requests"]
    assert record["email"] == address
    assert record["details"]["description"] == "Blue backpack with a red tag"
    assert record["texts"] == ["Jane called twice"]
    assert record["collected_items"] == ["Blue backpack"]

    erased = await desk.post("/people/erase", keeper, body)
    assert erased.json() == {"requests": 1}
    await _assert_removed(db_async, request_id)
    item = await db_async.get(FoundItem, item_id, populate_existing=True)
    assert item is not None
    assert item.handed_over_to is None
    assert (await _stored(db_async, bystander)).email is not None
    left = await db_async.scalars(
        select(OutboundEmail).where(OutboundEmail.to_email == address)
    )
    assert left.all() == []
    assert (await desk.post("/people/export", keeper, body)).json() == {"requests": []}

    trail = await db_async.scalars(
        select(AuditEntry)
        .where(
            AuditEntry.organisation_id == desk.org_id,
            AuditEntry.record_type == "request_person",
        )
        .order_by(AuditEntry.created_at)
    )
    entries = trail.all()
    assert [entry.action for entry in entries] == ["export", "erase", "export"]
    assert address not in json.dumps([entry.changes for entry in entries])


async def test_a_request_without_contact_details_can_only_be_closed(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    address = "gone@example.com"
    request_id = await desk.request_id("feedback", email=address)
    owner = desk.owner_headers
    await desk.post("/people/erase", owner, {"email": address})
    base = f"/requests/{request_id}"
    question = {"answer": "Are you there?"}
    assert (await desk.post(f"{base}/wait", owner, question)).status_code == 409
    assert (
        await desk.post(f"{base}/notes", owner, {"text": "It was Jane"})
    ).status_code == 409
    closed = await desk.post(f"{base}/complete", owner, {})
    assert closed.json()["state"] == "done"
    assert closed.json()["details"] is None
    assert closed.json()["history"][-1]["sent_to_sender"] is False
    reopened = await desk.post(f"{base}/reopen", owner, {"reason": "By mistake"})
    assert reopened.status_code == 409


async def test_details_go_after_the_organisations_own_retention_period(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    short = await open_desk(db_async, async_client, retention_days=90)
    long = await open_desk(db_async, async_client, retention_days=365)
    ids: dict[str, str] = {}
    for name, desk in (("short", short), ("long", long)):
        ids[name] = await desk.request_id("feedback")
        answer = {"answer": "Thank you, Jane"}
        await desk.post(f"/requests/{ids[name]}/complete", desk.owner_headers, answer)
    fresh = await short.request_id("feedback")
    await db_async.execute(
        update(SenderRequest)
        .where(SenderRequest.id.in_(ids.values()))
        .values(closed_at=utc_now() - timedelta(days=100))
    )
    await db_async.commit()
    await _remove_expired(db_async)
    await _assert_removed(db_async, ids["short"])
    assert (await _stored(db_async, ids["short"])).reference.startswith("REQ-")
    assert (await _stored(db_async, ids["long"])).email is not None
    assert (await _stored(db_async, fresh)).email is not None


async def test_a_request_nobody_closed_and_a_collectors_name_go_too(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    forgotten = await desk.request_id("feedback")
    item_id = await _collected(desk, await desk.request_id())
    await db_async.execute(
        update(SenderRequest)
        .where(SenderRequest.id == forgotten)
        .values(updated_at=utc_now() - timedelta(days=privacy.STALE_DAYS + 1))
    )
    await db_async.execute(
        update(FoundItem)
        .where(FoundItem.id == item_id)
        .values(released_at=utc_now() - timedelta(days=181))
    )
    await db_async.commit()
    await _remove_expired(db_async)
    await _assert_removed(db_async, forgotten)
    item = await db_async.get(FoundItem, item_id, populate_existing=True)
    assert item is not None
    assert item.handed_over_to is None


@pytest.mark.parametrize("verified", [True, False])
async def test_account_deletion_takes_requests_of_a_verified_address_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession, verified: bool
) -> None:
    desk = await open_desk(db_async, async_client)
    person = await make_user(db_async, verified=verified)
    request_id = await desk.request_id("feedback", email=person.email)
    await auth_service.delete_user(session=db_async, user=person)
    await db_async.commit()
    if verified:
        await _assert_removed(db_async, request_id)
    else:
        assert (await _stored(db_async, request_id)).email is not None


async def test_the_lookup_stops_when_the_details_are_gone(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    address = "lookup-gone@example.com"
    sent = await desk.send("feedback", email=address)
    await desk.post("/people/erase", desk.owner_headers, {"email": address})
    answer = await async_client.post(
        f"{API}/public/{desk.site_key}/status",
        json={"reference": sent.json()["reference"], "email": address},
    )
    assert answer.status_code == 404
