"""The staff inbox: keys, states, answers, assignment, settings, found items (#1892)."""

import json
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.notifications.models import Notification, OutboundEmail
from tests.factories import make_user
from tests.organisations.support import headers_for
from tests.requests.support import API, PAST, Desk, open_desk

REASON = {"answer": "Because of the example rule."}
ITEM = {
    "category": "bag",
    "description": "Blue backpack",
    "found_on": PAST,
    "place_found": "Gate 2",
    "storage_place": "Shelf 4",
}


async def _item(desk: Desk) -> str:
    made = await desk.post("/found-items", desk.owner_headers, ITEM)
    assert made.status_code == 201, made.text
    return str(made.json()["id"])


async def test_a_member_without_a_role_reaches_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    nobody = await desk.member()
    for path in ("/requests", "/found-items", "/settings"):
        answer = await async_client.get(f"{API}/org{path}", headers=nobody)
        assert answer.status_code == 403
    for path in ("/people/export", "/people/erase"):
        assert (
            await desk.post(path, nobody, {"email": "a@example.com"})
        ).status_code == 403


async def test_an_organisation_without_the_product_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client, apps=())
    answer = await async_client.get(f"{API}/org/requests", headers=desk.owner_headers)
    assert answer.status_code == 403


async def test_lists_and_people_routes_show_one_organisation_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    ours = await open_desk(db_async, async_client)
    theirs = await open_desk(db_async, async_client)
    address = "shared-sender@example.com"
    await ours.send("feedback", email=address)
    await _item(ours)
    for path in ("/requests", "/found-items"):
        seen = await async_client.get(f"{API}/org{path}", headers=theirs.owner_headers)
        assert seen.json() == {"data": [], "count": 0}
    exported = await theirs.post(
        "/people/export", theirs.owner_headers, {"email": address}
    )
    assert exported.json() == {"requests": []}
    erased = await theirs.post(
        "/people/erase", theirs.owner_headers, {"email": address}
    )
    assert erased.json() == {"requests": 0}
    kept = await ours.post("/people/export", ours.owner_headers, {"email": address})
    assert len(kept.json()["requests"]) == 1
    await async_client.put(
        f"{API}/org/settings",
        headers=theirs.owner_headers,
        json={"open_kinds": [], "airports": [], "teams": [], "retention_days": 90},
    )
    settings = await async_client.get(f"{API}/org/settings", headers=ours.owner_headers)
    assert settings.json()["retention_days"] == 180


async def test_the_work_on_a_request_is_kept_as_history_and_mailed(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    address = "history-sender@example.com"
    request_id = await desk.request_id("lost_property", email=address)
    officer = await desk.member("requests-officer")
    base = f"/requests/{request_id}"
    steps: tuple[tuple[str, dict[str, Any] | None, str], ...] = (
        ("start", None, "in_progress"),
        ("wait", {"answer": "What colour is the tag?"}, "waiting_for_sender"),
        ("notes", {"text": "Internal: ask the night team"}, "waiting_for_sender"),
        ("start", None, "in_progress"),
        ("complete", {"answer": "We found your bag."}, "done"),
    )
    for step, body, state in steps:
        answer = await desk.post(f"{base}/{step}", officer, body)
        assert answer.status_code in {200, 201}, answer.text
        assert answer.json()["state"] == state
    history = answer.json()["history"]
    assert [(line["action"], line["sent_to_sender"]) for line in history] == [
        ("received", False),
        ("started", False),
        ("waiting", True),
        ("note", False),
        ("started", False),
        ("completed", True),
    ]
    mails = await db_async.scalars(
        select(OutboundEmail)
        .where(
            OutboundEmail.to_email == address,
            OutboundEmail.organisation_id == desk.org_id,
        )
        .order_by(OutboundEmail.created_at)
    )
    texts = [json.dumps(mail.props) for mail in mails.all()]
    assert len(texts) == 3
    assert "What colour is the tag?" in texts[1]
    assert "We found your bag." in texts[2]
    assert not any("Internal" in text for text in texts)


async def test_a_closed_request_needs_the_reopen_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    base = f"/requests/{await desk.request_id()}"
    officer = await desk.member("requests-officer")
    manager = await desk.member("requests-manager")
    assert (
        await desk.post(f"{base}/reopen", manager, {"reason": "Not closed yet"})
    ).status_code == 409
    assert (await desk.post(f"{base}/decline", officer, REASON)).status_code == 200
    assert (await desk.post(f"{base}/start", officer)).status_code == 409
    assert (await desk.post(f"{base}/complete", officer, {})).status_code == 409
    reason = {"reason": "The sender wrote again"}
    assert (await desk.post(f"{base}/reopen", officer, reason)).status_code == 403
    reopened = await desk.post(f"{base}/reopen", manager, reason)
    assert reopened.json()["state"] == "in_progress"
    assert reopened.json()["closed_at"] is None


@pytest.mark.parametrize("kind", ["filming", "late_opening", "cold_storage"])
async def test_an_approval_kind_ends_only_with_the_approve_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession, kind: str
) -> None:
    desk = await open_desk(db_async, async_client)
    officer = await desk.member("requests-officer")
    approver = await desk.member("requests-approver")
    base = f"/requests/{await desk.request_id(kind)}"
    assert (await desk.post(f"{base}/complete", officer, REASON)).status_code == 409
    assert (await desk.post(f"{base}/decline", officer, REASON)).status_code == 409
    assert (await desk.post(f"{base}/approve", officer, REASON)).status_code == 403
    assert (await desk.post(f"{base}/reject", officer, REASON)).status_code == 403
    approved = await desk.post(f"{base}/approve", approver, REASON)
    assert approved.json()["state"] == "done"
    other = f"/requests/{await desk.request_id(kind)}"
    assert (await desk.post(f"{other}/reject", approver, {})).status_code == 422
    refused = await desk.post(f"{other}/reject", approver, REASON)
    assert refused.json()["state"] == "declined"


async def test_an_ordinary_kind_cannot_be_approved(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    approver = await desk.member("requests-approver")
    base = f"/requests/{await desk.request_id('feedback')}"
    assert (await desk.post(f"{base}/approve", approver, REASON)).status_code == 409


async def test_assistance_is_hidden_without_its_own_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    request_id = await desk.request_id("assistance")
    officer = await desk.member("requests-officer")
    helper = await desk.member("requests-assistance")
    url = f"{API}/org/requests"
    hidden = await async_client.get(url, headers=officer)
    assert hidden.json() == {"data": [], "count": 0}
    asked = await async_client.get(url, headers=officer, params={"kind": "assistance"})
    assert asked.json()["count"] == 0
    assert (
        await async_client.get(f"{url}/{request_id}", headers=officer)
    ).status_code == 404
    assert (
        await desk.post(f"/requests/{request_id}/start", officer)
    ).status_code == 404
    seen = await async_client.get(f"{url}/{request_id}", headers=helper)
    assert seen.json()["details"]["needs"] == ["wheelchair"]


async def test_assignment_to_a_person_who_can_open_it_or_a_known_team(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    request_id = await desk.request_id()
    assistance_id = await desk.request_id("assistance")
    url = f"{API}/org/requests/{request_id}/assignment"
    officer, stranger, bare = [await make_user(db_async) for _ in range(3)]
    await desk.join(officer, "requests-officer")
    await desk.join(bare)
    owner = desk.owner_headers

    async def put(target: str, body: dict[str, Any]) -> httpx.Response:
        return await async_client.put(target, headers=owner, json=body)

    for user in (stranger, bare):
        assert (await put(url, {"assignee_user_id": str(user.id)})).status_code == 422
    assert (await put(url, {"team": "No such team"})).status_code == 422
    done = await put(
        url, {"assignee_user_id": str(officer.id), "team": "Terminal desk"}
    )
    assert done.status_code == 200, done.text
    assert done.json()["team"] == "Terminal desk"
    # An officer may not read assistance, so cannot be given one.
    refused = await put(
        f"{API}/org/requests/{assistance_id}/assignment",
        {"assignee_user_id": str(officer.id)},
    )
    assert refused.status_code == 422
    mine = await async_client.get(
        f"{API}/org/requests",
        headers=headers_for(officer, desk.org_id),
        params={"mine": True, "state": "new", "team": "Terminal desk"},
    )
    assert [row["id"] for row in mine.json()["data"]] == [request_id]
    notice = await db_async.scalar(
        select(Notification).where(Notification.recipient_user_id == officer.id)
    )
    assert notice is not None
    assert "Jane" not in notice.title + notice.body
    cleared = await put(url, {})
    assert cleared.json()["assignee_user_id"] is None


async def test_settings_open_the_forms(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client, open_kinds=())
    manager = await desk.member("requests-manager")
    officer = await desk.member("requests-officer")
    body = {
        "open_kinds": ["filming"],
        "airports": ["North", "South"],
        "teams": ["Ramp"],
        "retention_days": 120,
    }
    url = f"{API}/org/settings"
    assert (await async_client.put(url, headers=officer, json=body)).status_code == 403
    saved = await async_client.put(url, headers=manager, json=body)
    assert saved.json() == body
    offered = await async_client.get(f"{API}/public/{desk.site_key}/forms")
    assert offered.json() == {
        "kinds": ["filming"],
        "airports": ["North", "South"],
        "retention_days": 120,
    }
    for wrong in ({"retention_days": 5}, {"teams": ["Ramp", "Ramp"]}):
        refused = await async_client.put(url, headers=manager, json={**body, **wrong})
        assert refused.status_code == 422


async def test_a_found_item_is_matched_and_handed_over(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    officer = await desk.member("requests-officer")
    manager = await desk.member("requests-manager")
    request_id = await desk.request_id()
    feedback_id = await desk.request_id("feedback")
    item = f"/found-items/{await _item(desk)}"
    read = await async_client.get(f"{API}/org{item}", headers=officer)
    assert read.json()["reference"].startswith("FND-")
    moved = await async_client.patch(
        f"{API}/org{item}", headers=officer, json={"storage_place": "Safe"}
    )
    assert moved.json()["storage_place"] == "Safe"
    assert moved.json()["place_found"] == ITEM["place_found"]
    assert (
        await desk.post(f"{item}/match", officer, {"request_id": feedback_id})
    ).status_code == 409
    matched = await desk.post(f"{item}/match", officer, {"request_id": request_id})
    assert matched.json()["state"] == "matched"
    shown = await async_client.get(f"{API}/org/requests/{request_id}", headers=officer)
    assert shown.json()["found_item_ids"] == [matched.json()["id"]]
    # A matched item cannot be thrown away.
    note = {"note": "Given to charity"}
    assert (await desk.post(f"{item}/dispose", manager, note)).status_code == 409
    person = {"handed_over_to": "Jane Reader", "identity_checked": False}
    assert (await desk.post(f"{item}/hand-over", officer, person)).status_code == 422
    person["identity_checked"] = True
    given = await desk.post(f"{item}/hand-over", officer, person)
    assert given.json()["state"] == "handed_over"
    assert (await desk.post(f"{item}/unmatch", officer)).status_code == 409
    edit = await async_client.patch(
        f"{API}/org{item}", headers=officer, json={"storage_place": "Gone"}
    )
    assert edit.status_code == 409


async def test_disposal_has_its_own_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    officer = await desk.member("requests-officer")
    manager = await desk.member("requests-manager")
    item = f"/found-items/{await _item(desk)}"
    note = {"note": "Given to charity"}
    assert (await desk.post(f"{item}/dispose", officer, note)).status_code == 403
    gone = await desk.post(f"{item}/dispose", manager, note)
    assert gone.json()["state"] == "disposed"
    held = await async_client.get(
        f"{API}/org/found-items",
        headers=officer,
        params={"state": "stored", "category": "bag", "found_from": PAST},
    )
    assert held.json()["count"] == 0


async def test_the_audit_trail_names_no_sender(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    request_id = await desk.request_id("assistance", email="audited@example.com")
    owner = desk.owner_headers
    await desk.post(f"/requests/{request_id}/notes", owner, {"text": "Call Jane back"})
    await desk.post(f"/requests/{request_id}/complete", owner, REASON)
    item = f"/found-items/{await _item(desk)}"
    person = {"handed_over_to": "Jane Reader", "identity_checked": True}
    await desk.post(f"{item}/hand-over", owner, person)
    rows = await db_async.scalars(
        select(AuditEntry).where(AuditEntry.organisation_id == desk.org_id)
    )
    found = [row for row in rows.all() if row.record_type.startswith("request")]
    assert {"request", "request_found_item"} <= {row.record_type for row in found}
    written = json.dumps([row.changes for row in found])
    for secret in ("Jane", "audited@", "wheelchair", "backpack", "555 0100"):
        assert secret not in written
