"""Export, erasure, account deletion and removal after the retention period (#1892)."""

import uuid
from collections.abc import Sequence
from datetime import datetime, timedelta

import httpx
import pytest
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import service as auth_service
from src.notifications.models import OutboundEmail
from src.notifications.service import enqueue_email
from src.requests import privacy
from src.requests.models import (
    FoundItem,
    RequestEvent,
    RequestSettings,
    SenderRequest,
)
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.organisations.support import headers_for
from tests.requests.support import API, PAST, Desk, open_desk, site_of


async def _stored(db: AsyncSession, request_id: str) -> SenderRequest:
    row = await db.get(SenderRequest, request_id, populate_existing=True)
    assert row is not None
    return row


async def _assert_removed(db: AsyncSession, request_id: str) -> None:
    row = await _stored(db, request_id)
    assert (row.name, row.email, row.phone, row.details) == (None, None, None, None)
    assert row.sender_hash is None
    assert row.contact_removed_at is not None
    texts = await db.scalars(
        select(RequestEvent.text).where(RequestEvent.request_id == request_id)
    )
    assert set(texts.all()) == {None}


async def _erase(desk: Desk, address: str) -> None:
    keeper = await desk.keeper()
    erased = await desk.post("/people/erase", keeper, {"email": address})
    assert erased.json() == {"requests": 1, "footage_included": False}, erased.text


async def _remove_expired(db: AsyncSession) -> None:
    while await privacy.remove_expired_batch(db, utc_now()) is not None:
        await db.commit()


#: Not the sender: a relative can come for the item.
COLLECTOR = "Pat Relative"


async def _collected(
    desk: Desk,
    request_id: str,
    *,
    by: str = COLLECTOR,
    description: str = "Blue backpack",
) -> str:
    """A found item matched to the request and handed over."""
    owner = desk.owner_headers
    made = await desk.post(
        "/found-items",
        owner,
        {
            "category": "bag",
            "description": description,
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
        {"handed_over_to": by, "identity_checked": True},
    )
    assert given.status_code == 200, given.text
    return item_id


async def test_an_export_keeps_each_item_with_its_collector(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    address = "two-items@example.com"
    request_id = await desk.request_id(email=address)
    await _collected(desk, request_id, by="Zoe First", description="Red umbrella")
    await _collected(desk, request_id, by="Abel Second", description="Black coat")
    exported = await desk.post(
        "/people/export", await desk.keeper(), {"email": address}
    )
    [record] = exported.json()["requests"]
    assert record["collected_items"] == ["Red umbrella", "Black coat"]
    assert record["collected_by"] == ["Zoe First", "Abel Second"]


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
    keeper = await desk.keeper()
    body = {"email": address.upper()}

    exported = await desk.post("/people/export", keeper, body)
    [record] = exported.json()["requests"]
    assert record["email"] == address
    assert record["details"]["description"] == "Blue backpack with a red tag"
    assert record["texts"] == ["Jane called twice"]
    assert record["collected_items"] == ["Blue backpack"]
    assert record["collected_by"] == [COLLECTOR]

    erased = await desk.post("/people/erase", keeper, body)
    assert erased.json() == {"requests": 1, "footage_included": False}
    await _assert_removed(db_async, request_id)
    item = await db_async.get(FoundItem, item_id, populate_existing=True)
    assert item is not None
    assert (item.handed_over_to, item.description) == (None, None)
    assert (await _stored(db_async, bystander)).email is not None
    left = await db_async.scalars(
        select(OutboundEmail).where(OutboundEmail.to_email == address)
    )
    assert left.all() == []
    assert (await desk.post("/people/export", keeper, body)).json() == {
        "requests": [],
        "assistance_left_out": 0,
        "footage_included": False,
    }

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
    assert [entry.changes[0]["new"] for entry in entries] == [1, 1, 0]


async def test_a_request_without_contact_details_can_only_be_closed(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    address = "gone@example.com"
    request_id = await desk.request_id("feedback", email=address)
    owner = desk.owner_headers
    await _erase(desk, address)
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
    # Thrown away: a passport's description and the note carry a name as well.
    made = await desk.post(
        "/found-items",
        desk.owner_headers,
        {
            "category": "document",
            "description": "Passport of Jane Reader",
            "found_on": PAST,
            "place_found": "Gate 2",
            "storage_place": "Safe",
        },
    )
    passport_id = made.json()["id"]
    await desk.post(
        f"/found-items/{passport_id}/dispose",
        desk.owner_headers,
        {"note": "Sent to the office that issued it to Jane"},
    )
    await db_async.execute(
        update(FoundItem)
        .where(FoundItem.id == passport_id)
        .values(released_at=utc_now() - timedelta(days=181))
    )
    kept = await _collected(desk, await desk.request_id())
    await db_async.commit()
    await _remove_expired(db_async)
    await _assert_removed(db_async, forgotten)
    for gone in (item_id, passport_id):
        item = await db_async.get(FoundItem, gone, populate_existing=True)
        assert item is not None
        assert (item.description, item.disposal_note, item.handed_over_to) == (
            None,
            None,
            None,
        )
    recent = await db_async.get(FoundItem, kept, populate_existing=True)
    assert recent is not None
    assert recent.handed_over_to == COLLECTOR


@pytest.mark.parametrize("verified", [True, False])
async def test_account_deletion_takes_requests_of_a_verified_address_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession, verified: bool
) -> None:
    desk = await open_desk(db_async, async_client)
    person = await make_user(db_async, verified=verified)
    request_id = await desk.request_id("feedback", email=person.email)
    assigned = await async_client.put(
        f"{API}/org/requests/{request_id}/assignment",
        headers=desk.owner_headers,
        json={"assignee_user_id": str(desk.owner.id)},
    )
    assert assigned.status_code == 200
    await auth_service.delete_user(session=db_async, user=person)
    await db_async.commit()
    await _assert_assignment(db_async, request_id, desk.owner.id)
    if verified:
        await _assert_removed(db_async, request_id)
    else:
        assert (await _stored(db_async, request_id)).email is not None


async def _assert_assignment(
    db: AsyncSession, request_id: str, staff_id: uuid.UUID
) -> None:
    event = await db.scalar(
        select(RequestEvent).where(
            RequestEvent.request_id == request_id, RequestEvent.action == "assigned"
        )
    )
    assert event is not None
    assert event.actor_user_id == staff_id
    assert event.assignee_user_id == staff_id
    assert event.text is None


async def test_the_lookup_stops_when_the_details_are_gone(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    address = "lookup-gone@example.com"
    sent = await desk.send("feedback", email=address)
    await _erase(desk, address)
    answer = await async_client.post(
        f"{API}/public/{desk.site_key}/status",
        json={"reference": sent.json()["reference"], "email": address},
    )
    assert answer.status_code == 404


@pytest.mark.parametrize(
    ("kind", "step"),
    [
        ("feedback", "complete"),
        ("feedback", "decline"),
        ("filming", "reject"),
    ],
)
async def test_an_answer_after_removal_is_not_stored(
    async_client: httpx.AsyncClient, db_async: AsyncSession, kind: str, step: str
) -> None:
    desk = await open_desk(db_async, async_client)
    address = f"after-{step}@example.com"
    request_id = await desk.request_id(kind, email=address)
    await _erase(desk, address)
    answer = {"answer": "We phoned Jane Reader about it"}
    closed = await desk.post(
        f"/requests/{request_id}/{step}", desk.owner_headers, answer
    )
    assert closed.status_code == 200, closed.text
    assert closed.json()["closed_at"] is not None
    await _assert_removed(db_async, request_id)


async def test_a_name_does_not_come_back_through_a_hand_over(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    address = "matched-then-erased@example.com"
    request_id = await desk.request_id(email=address)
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
    item = f"/found-items/{made.json()['id']}"
    await desk.post(f"{item}/match", owner, {"request_id": request_id})
    await _erase(desk, address)
    given = await desk.post(
        f"{item}/hand-over",
        owner,
        {"handed_over_to": "Jane Reader", "identity_checked": True},
    )
    assert given.status_code == 200, given.text
    assert given.json()["handed_over_to"] is None
    # Still held when the details went, so staff could recognise it until now.
    assert given.json()["description"] == "Blue backpack"


async def test_erasure_does_not_open_a_way_to_approve_ones_own_request(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """The check compares addresses, and the sender's is gone. Refusing still closes."""
    desk = await open_desk(db_async, async_client)
    approver = await make_user(db_async)
    await desk.join(approver, "requests-approver")
    headers = headers_for(approver, desk.org_id)
    request_id = await desk.request_id("filming", email=approver.email)
    base = f"/requests/{request_id}"
    assert (await desk.post(f"{base}/approve", headers, {})).status_code == 409
    await _erase(desk, approver.email)
    assert (await desk.post(f"{base}/approve", headers, {})).status_code == 409
    refused = await desk.post(f"{base}/reject", headers, {"answer": "Not needed"})
    assert refused.status_code == 200, refused.text
    assert refused.json()["state"] == "declined"


@pytest.mark.parametrize(("shown", "setting"), [(90, 730), (730, 90)])
async def test_the_shorter_of_the_period_shown_and_todays_is_promised(
    async_client: httpx.AsyncClient, db_async: AsyncSession, shown: int, setting: int
) -> None:
    """The setting can change between reading the page and sending the form."""
    desk = await open_desk(db_async, async_client, retention_days=setting)
    request_id = await desk.request_id("feedback", retention_days=shown)
    assert (await _stored(db_async, request_id)).promised_days == 90


async def test_the_promised_period_holds_when_the_setting_grows(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client, retention_days=100)
    promised = await desk.request_id("feedback")
    await _set_retention(db_async, desk, 365)
    later = await desk.request_id("feedback")
    for request_id in (promised, later):
        await desk.post(f"/requests/{request_id}/complete", desk.owner_headers, {})
    await db_async.execute(
        update(SenderRequest)
        .where(SenderRequest.id.in_((promised, later)))
        .values(closed_at=utc_now() - timedelta(days=110))
    )
    await db_async.commit()
    await _remove_expired(db_async)
    await _assert_removed(db_async, promised)
    assert (await _stored(db_async, later)).email is not None
    # A shorter setting of today counts for older requests as well.
    await _set_retention(db_async, desk, 90)
    await _remove_expired(db_async)
    await _assert_removed(db_async, later)


async def _set_retention(db: AsyncSession, desk: Desk, days: int) -> None:
    await db.execute(
        update(RequestSettings)
        .where(RequestSettings.organisation_id == desk.org_id)
        .values(retention_days=days)
        .execution_options(synchronize_session="fetch")
    )
    await db.commit()


async def test_a_note_counts_as_activity(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    request_id = await desk.request_id("feedback")
    await db_async.execute(
        update(SenderRequest)
        .where(SenderRequest.id == request_id)
        .values(updated_at=utc_now() - timedelta(days=privacy.STALE_DAYS + 1))
    )
    await db_async.commit()
    note = {"text": "Still waiting for the contractor"}
    await desk.post(f"/requests/{request_id}/notes", desk.owner_headers, note)
    await _remove_expired(db_async)
    assert (await _stored(db_async, request_id)).email is not None


async def test_erasing_leaves_the_organisations_other_mail_alone(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    address = "two-mails@example.com"
    await desk.request_id("feedback", email=address)
    enqueue_email(
        session=db_async,
        to_email=address,
        subject="Your newsletter",
        transactional=False,
        html="<p>News</p>",
        organisation_id=desk.org_id,
    )
    await db_async.commit()
    await _erase(desk, address)
    left = await db_async.scalars(
        select(OutboundEmail.subject).where(OutboundEmail.to_email == address)
    )
    assert left.all() == ["Your newsletter"]


async def test_erasing_the_inboxs_own_address_keeps_the_notices_about_others(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    inbox = (await site_of(db_async, desk.site_key)).contact_recipient
    assert inbox is not None
    other = await desk.request_id("feedback", email="somebody-else@example.com")
    own = await desk.request_id("feedback", email=inbox)
    await _erase(desk, inbox)
    left = await db_async.scalars(
        select(OutboundEmail.dedupe_key).where(OutboundEmail.to_email == inbox)
    )
    assert set(left.all()) == {f"request-notice:{other}", f"request-notice:{own}"}


async def test_a_request_sent_while_erasing_keeps_its_confirmation(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    desk = await open_desk(db_async, async_client)
    address = f"again-{desk.site_key}@example.com"
    old = [await desk.request_id("feedback", email=address) for _ in range(2)]
    remove = privacy._remove
    sent: list[str] = []

    async def remove_then_send(
        session: AsyncSession,
        requests: Sequence[SenderRequest],
        now: datetime,
        *,
        actor_id: uuid.UUID | None = None,
    ) -> int:
        removed = await remove(session, requests, now, actor_id=actor_id)
        sent.append(await desk.request_id("filming", email=address))
        return removed

    monkeypatch.setattr(privacy, "_remove", remove_then_send)
    erased = await desk.post("/people/erase", await desk.keeper(), {"email": address})
    assert erased.json() == {"requests": len(old), "footage_included": False}, (
        erased.text
    )
    left = await db_async.scalars(
        select(OutboundEmail.dedupe_key).where(OutboundEmail.to_email == address)
    )
    assert left.all() == [f"request:{sent[0]}:received"]
    assert (await _stored(db_async, sent[0])).email == address


async def test_an_export_says_how_many_assistance_requests_it_leaves_out(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    address = f"both-{desk.site_key}@example.com"
    await desk.request_id("feedback", email=address)
    await desk.request_id("assistance", email=address)
    body = {"email": address}
    keeper = await desk.keeper()
    partly = (await desk.post("/people/export", keeper, body)).json()
    assert [row["kind"] for row in partly["requests"]] == ["feedback"]
    assert partly["assistance_left_out"] == 1
    both = await desk.keeper("requests-assistance")
    whole = (await desk.post("/people/export", both, body)).json()
    assert {row["kind"] for row in whole["requests"]} == {"feedback", "assistance"}
    assert whole["assistance_left_out"] == 0


async def test_removal_and_the_search_by_email_have_an_index(
    db_async: AsyncSession,
) -> None:
    rows = await db_async.execute(
        text(
            "SELECT indexname, indexdef FROM pg_indexes "
            "WHERE schemaname = 'requests' AND tablename IN ('request', 'found_item')"
        )
    )
    found = {row.indexname: row.indexdef for row in rows}
    for name, column in (
        ("request_closed_idx", "(closed_at) WHERE (contact_removed_at IS NULL)"),
        ("request_untouched_idx", "(updated_at) WHERE (contact_removed_at IS NULL)"),
        ("found_item_removal_idx", "(released_at) WHERE (description IS NOT NULL)"),
        ("request_email_idx", "(email, organisation_id)"),
    ):
        assert found[name].endswith(column)


@pytest.mark.parametrize("erase", [True, False])
async def test_ordinary_request_audit_includes_steps_and_removal(
    async_client: httpx.AsyncClient, db_async: AsyncSession, erase: bool
) -> None:
    desk = await open_desk(db_async, async_client)
    address = f"{desk.site_key}@example.com"
    request_id = await desk.request_id("filming", email=address)
    path = f"/requests/{request_id}"
    assigned = await async_client.put(
        f"{API}/org{path}/assignment",
        headers=desk.owner_headers,
        json={"team": "Terminal desk", "assignee_user_id": str(desk.owner.id)},
    )
    assert assigned.status_code == 200, assigned.text
    approved = await desk.post(f"{path}/approve", desk.owner_headers, {})
    assert approved.status_code == 200, approved.text
    if erase:
        await _erase(desk, address)
    else:
        request = await _stored(db_async, request_id)
        assert request.closed_at is not None
        later = request.closed_at + timedelta(days=181)
        assert await privacy.remove_expired_batch(db_async, later) == 1
        await db_async.commit()
    await _assert_assignment(db_async, request_id, desk.owner.id)
    rows = (
        await db_async.scalars(
            select(AuditEntry)
            .where(
                AuditEntry.record_type == "request", AuditEntry.record_id == request_id
            )
            .order_by(AuditEntry.created_at)
        )
    ).all()
    assert [row.action for row in rows] == ["create", "update", "update", "update"]
    fields = [{change["field"] for change in row.changes} for row in rows]
    assert {"reference", "site_key", "promised_days", "state"} <= fields[0]
    assert fields[1:] == [
        {"team", "assignee_user_id"},
        {"state", "closed_at", "state_changed_at"},
        {"contact_removed_at"},
    ]
    assert not set.union(*fields) & {"kind", "details", "email", "mails_at"}


async def test_footage_never_counts_as_omitted_assistance_or_reveals_an_erasure(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    body = {"email": f"{desk.site_key}@example.com"}
    sent = await desk.send("footage", **body)
    keeper = await desk.keeper()
    hidden = await desk.post("/people/export", keeper, body)
    assert hidden.json() == {
        "requests": [],
        "assistance_left_out": 0,
        "footage_included": False,
    }
    granted = await desk.keeper("requests-footage")
    shown = await desk.post("/people/export", granted, body)
    assert shown.json()["footage_included"] is True
    assert shown.json()["requests"][0]["reference"] == sent.json()["reference"]
    assert (await desk.post("/people/erase", keeper, body)).json() == {
        "requests": 0,
        "footage_included": False,
    }
    assert (await desk.post("/people/erase", granted, body)).json() == {
        "requests": 1,
        "footage_included": True,
    }
    for headers, included in [(keeper, False), (granted, True)]:
        empty = await desk.post("/people/export", headers, body)
        assert empty.json()["requests"] == []
        assert empty.json()["footage_included"] is included
        assert (await desk.post("/people/erase", headers, body)).json() == {
            "requests": 0,
            "footage_included": included,
        }
    trail = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.organisation_id == desk.org_id,
                AuditEntry.record_type.in_(["request", "request_person"]),
            )
        )
    ).all()
    assert len(trail) == 8
    assert all(row.record_type == "request_person" for row in trail)
    assert all(row.changes[0]["new"] == 0 for row in trail)
    erased_by = await db_async.scalar(
        select(RequestEvent.actor_user_id).where(
            RequestEvent.organisation_id == desk.org_id,
            RequestEvent.action == "contact_removed",
        )
    )
    assert erased_by is not None
    assert erased_by in {row.actor_user_id for row in trail if row.action == "erase"}


async def test_mixed_privacy_counts_keep_the_shared_count_for_ordinary_requests(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    body = {"email": f"{desk.site_key}@example.com"}
    for kind in ("noise", "footage"):
        assert (await desk.send(kind, **body)).status_code == 201
    granted = await desk.keeper("requests-footage")
    exported = await desk.post("/people/export", granted, body)
    assert len(exported.json()["requests"]) == 2
    erased = await desk.post("/people/erase", granted, body)
    assert erased.json() == {"requests": 2, "footage_included": True}
    trail = await db_async.scalars(
        select(AuditEntry).where(
            AuditEntry.organisation_id == desk.org_id,
            AuditEntry.record_type == "request_person",
        )
    )
    assert {row.action: row.changes[0]["new"] for row in trail} == {
        "export": 1,
        "erase": 1,
    }


async def test_footage_expires_even_while_open_and_recently_updated(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client, retention_days=730)
    address = f"{desk.site_key}@example.com"
    sent = await desk.send("footage", email=address, retention_days=730)
    row = await db_async.scalar(
        select(SenderRequest).where(SenderRequest.reference == sent.json()["reference"])
    )
    assert row is not None
    assert row.promised_days == 90
    request_id = row.id
    officer = await make_user(db_async)
    await desk.join(
        officer, "requests-footage", "requests-officer", "requests-approver"
    )
    headers = headers_for(officer, desk.org_id)
    path = f"/requests/{request_id}"
    assert (await desk.post(f"{path}/start", headers, {})).status_code == 200
    assert (
        await async_client.put(
            f"{API}/org{path}/assignment",
            headers=headers,
            json={"team": "Terminal desk", "assignee_user_id": str(officer.id)},
        )
    ).status_code == 200
    row.created_at = utc_now() - timedelta(days=89)
    await db_async.commit()
    await _remove_expired(db_async)
    assert (await _stored(db_async, row.id)).email == address
    row.created_at -= timedelta(days=1)
    await db_async.commit()
    assert await privacy.remove_expired_batch(db_async, utc_now()) == 0
    await db_async.commit()
    await _assert_assignment(db_async, row.id, officer.id)
    await _assert_removed(db_async, row.id)
    assert not await db_async.scalar(
        select(OutboundEmail).where(OutboundEmail.to_email == address)
    )
    closed = await desk.post(f"{path}/reject", headers, {"answer": "Example decision"})
    assert closed.status_code == 200, closed.text
    assert [event["action"] for event in closed.json()["history"]] == [
        "received",
        "started",
        "assigned",
        "contact_removed",
        "refused",
    ]
    trail = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.organisation_id == desk.org_id,
                AuditEntry.record_type == "request",
                AuditEntry.record_id == request_id,
            )
        )
    ).all()
    assert trail == []
    actors = [event["actor_user_id"] for event in closed.json()["history"]]
    assert actors[1] is not None
    assert actors == [None, actors[1], actors[1], None, actors[1]]
