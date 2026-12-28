"""The staff inbox: keys, states, answers, assignment, settings, found items (#1892)."""

import asyncio
import hashlib
import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import idempotency
from src.audit.models import AuditEntry
from src.notifications.models import Notification, OutboundEmail
from src.requests import router, service
from src.requests.models import RequestSettings, SenderRequest
from src.requests.schemas import RequestNoteCreate
from tests.factories import make_user
from tests.organisations.support import headers_for
from tests.requests.support import API, ITEM, PAST, Desk, open_desk

REASON = {"answer": "Because of the example rule."}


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


async def test_owners_and_admins_do_not_hold_one_persons_data(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Both keys need a role given by name, in a bundle of their own, and a session
    that passed the second step."""
    desk = await open_desk(db_async, async_client)
    keeper = await desk.keeper()
    one_step = await desk.member("requests-privacy")
    for path in ("/people/export", "/people/erase"):
        body = {"email": "a@example.com"}
        assert (await desk.post(path, desk.owner_headers, body)).status_code == 403
        assert (await desk.post(path, one_step, body)).status_code == 403
        assert (await desk.post(path, keeper, body)).status_code == 200
    answer = await async_client.get(f"{API}/org/requests", headers=keeper)
    assert answer.status_code == 403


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
    await ours.item_id()
    for path in ("/requests", "/found-items"):
        seen = await async_client.get(f"{API}/org{path}", headers=theirs.owner_headers)
        assert (seen.json()["data"], seen.json()["count"]) == ([], 0)
    exported = await theirs.post(
        "/people/export", await theirs.keeper(), {"email": address}
    )
    assert exported.json() == {"requests": [], "assistance_left_out": 0}
    erased = await theirs.post(
        "/people/erase", await theirs.keeper(), {"email": address}
    )
    assert erased.json() == {"requests": 0}
    kept = await ours.post("/people/export", await ours.keeper(), {"email": address})
    assert len(kept.json()["requests"]) == 1
    await async_client.put(
        f"{API}/org/settings",
        headers=theirs.owner_headers,
        json={"open_kinds": [], "airports": [], "teams": [], "retention_days": 90},
    )
    settings = await async_client.get(f"{API}/org/settings", headers=ours.owner_headers)
    assert settings.json()["retention_days"] == 180


async def _texts(db: AsyncSession, desk: Desk, address: str) -> list[str]:
    """The mails that wait for one sender."""
    mails = await db.scalars(
        select(OutboundEmail).where(
            OutboundEmail.to_email == address,
            OutboundEmail.organisation_id == desk.org_id,
        )
    )
    return [json.dumps(mail.props) for mail in mails.all()]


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
        if step == "wait":
            asked = await _texts(db_async, desk, address)
    history = answer.json()["history"]
    assert [(line["action"], line["sent_to_sender"]) for line in history] == [
        ("received", False),
        ("started", False),
        ("waiting", True),
        ("note", False),
        ("started", False),
        ("completed", True),
    ]
    assert [line["mail"] for line in history] == [
        "not_sent",
        None,
        "not_sent",
        None,
        None,
        "waiting",
    ]
    # Nothing had left yet, so each answer took the place of the mail before it.
    assert len(asked) == 1
    assert "What colour is the tag?" in asked[0]
    texts = await _texts(db_async, desk, address)
    assert len(texts) == 1
    assert "We found your bag." in texts[0]
    assert "Internal" not in asked[0] + texts[0]


async def test_a_question_about_assistance_never_points_to_the_contact_form(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Its messages reach people who may not read assistance requests."""
    desk = await open_desk(db_async, async_client)
    officer = await desk.member("requests-officer", "requests-assistance")
    told = {}
    for kind in ("feedback", "assistance"):
        address = f"{kind}-{desk.site_key}@example.com"
        request_id = await desk.request_id(kind, email=address)
        question = {"answer": "Call 555 0100: which flight?"}
        asked = await desk.post(f"/requests/{request_id}/wait", officer, question)
        assert asked.status_code == 200, asked.text
        mail = await db_async.scalar(
            select(OutboundEmail).where(OutboundEmail.to_email == address)
        )
        assert mail is not None
        told[kind] = json.dumps(mail.props)
    instruction = "To answer, use the contact form"
    assert instruction in told["feedback"]
    assert instruction not in told["assistance"]
    assert "Do not use the contact form" in told["assistance"]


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
    # A notice is also mailed: it never says which kind.
    assert "ost property" not in notice.title + notice.body
    # Somebody can still take it over after the team left the settings.
    settings = {"open_kinds": [], "airports": [], "teams": [], "retention_days": 90}
    await async_client.put(f"{API}/org/settings", headers=owner, json=settings)
    kept = await put(
        url, {"assignee_user_id": str(desk.owner.id), "team": "Terminal desk"}
    )
    assert kept.status_code == 200, kept.text
    cleared = await put(url, {})
    assert cleared.json()["assignee_user_id"] is None


async def test_a_disabled_account_is_not_offered_or_given_a_request(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """They keep their membership, but cannot sign in to do the work."""
    desk = await open_desk(db_async, async_client)
    officer = await make_user(db_async)
    await desk.join(officer, "requests-officer")
    officer.is_active = False
    await db_async.commit()
    base = f"{API}/org/requests/{await desk.request_id()}"
    listed = await async_client.get(f"{base}/assignees", headers=desk.owner_headers)
    assert [row["user_id"] for row in listed.json()["data"]] == [str(desk.owner.id)]
    given = await async_client.put(
        f"{base}/assignment",
        headers=desk.owner_headers,
        json={"assignee_user_id": str(officer.id)},
    )
    assert given.status_code == 422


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
    assert saved.json() == {**body, "can_change": True}
    read = await async_client.get(url, headers=officer)
    assert read.json() == {**body, "can_change": False}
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
    item = f"/found-items/{await desk.item_id()}"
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
    assert given.json()["identity_checked"] is True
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
    item = f"/found-items/{await desk.item_id()}"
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
    item = f"/found-items/{await desk.item_id()}"
    person = {"handed_over_to": "Jane Reader", "identity_checked": True}
    await desk.post(f"{item}/hand-over", owner, person)
    rows = await db_async.scalars(
        select(AuditEntry).where(AuditEntry.organisation_id == desk.org_id)
    )
    # The settings row names the open forms, which are public anyway.
    kinds_of_row = {"request", "request_found_item"}
    found = [row for row in rows.all() if row.record_type in kinds_of_row]
    assert {row.record_type for row in found} == kinds_of_row
    written = json.dumps([row.changes for row in found])
    for secret in (
        "Jane",
        "audited@",
        "wheelchair",
        "backpack",
        "555 0100",
        # The organisation's history has readers without the assistance key.
        "assistance",
        "Shelf 4",
    ):
        assert secret not in written


async def _last_mail(db: AsyncSession, address: str) -> OutboundEmail:
    mail = await db.scalar(
        select(OutboundEmail)
        .where(OutboundEmail.to_email == address)
        .order_by(OutboundEmail.created_at.desc())
        .limit(1)
    )
    assert mail is not None
    return mail


@pytest.mark.parametrize(
    ("kind", "step", "decision", "title"),
    [
        ("filming", "approve", "approved", "Your request was approved"),
        ("filming", "reject", "declined", "Your request was declined"),
        ("feedback", "complete", "done", "Your request is done"),
        ("feedback", "decline", "declined", "Your request was declined"),
    ],
)
async def test_the_mail_and_the_lookup_name_the_decision(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    kind: str,
    step: str,
    decision: str,
    title: str,
) -> None:
    desk = await open_desk(db_async, async_client)
    address = f"decided-{step}-{desk.site_key}@example.com"
    request_id = await desk.request_id(kind, email=address)
    base = f"/requests/{request_id}"
    owner = desk.owner_headers
    closed = await desk.post(f"{base}/{step}", owner, REASON)
    assert closed.status_code == 200, closed.text
    mail = await _last_mail(db_async, address)
    assert mail.subject.startswith(title)
    lookup = {"reference": closed.json()["reference"], "email": address}
    url = f"{API}/public/{desk.site_key}/status"
    found = await async_client.post(url, json=lookup)
    assert found.json()["decision"] == decision

    reason = "Internal: the night team was wrong"
    await desk.post(f"{base}/reopen", owner, {"reason": reason})
    again = await _last_mail(db_async, address)
    assert again.id != mail.id
    assert again.subject.startswith("We are looking at your request again")
    assert "Internal" not in json.dumps(again.props)
    found = await async_client.post(url, json=lookup)
    assert (found.json()["state"], found.json()["decision"]) == ("in_progress", None)


async def test_nobody_decides_on_a_request_from_their_own_address(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    name = f"approver{desk.site_key[-10:]}"
    approver = await make_user(db_async, email=f"{name}@gmail.com")
    await desk.join(approver, "requests-approver")
    own = headers_for(approver, desk.org_id)
    # The same mailbox, spelled differently.
    request_id = await desk.request_id("filming", email=f"{name}+film@gmail.com")
    for step in ("approve", "reject"):
        refused = await desk.post(f"/requests/{request_id}/{step}", own, REASON)
        assert refused.status_code == 409, refused.text
    colleague = await desk.member("requests-approver")
    decided = await desk.post(f"/requests/{request_id}/approve", colleague, REASON)
    assert decided.json()["state"] == "done"


async def test_who_can_be_assigned_is_listed_by_name(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    officer, helper, bare = [await make_user(db_async) for _ in range(3)]
    await desk.join(officer, "requests-officer")
    await desk.join(helper, "requests-assistance")
    await desk.join(bare)
    helping = headers_for(helper, desk.org_id)
    ordinary = await desk.request_id("feedback")
    assistance = await desk.request_id("assistance")

    async def listed(request_id: str, headers: dict[str, str]) -> httpx.Response:
        return await async_client.get(
            f"{API}/org/requests/{request_id}/assignees", headers=headers
        )

    everybody = {str(person.id) for person in (officer, helper, desk.owner)}
    seen = (await listed(ordinary, desk.owner_headers)).json()["data"]
    assert {row["user_id"] for row in seen} == everybody
    assert {tuple(sorted(row)) for row in seen} == {("name", "user_id")}
    assert {row["name"] for row in seen} == {"Test User"}
    # Assistance: only those who may open it, and the list itself is closed to others.
    seen = (await listed(assistance, helping)).json()["data"]
    assert {row["user_id"] for row in seen} == everybody - {str(officer.id)}
    hidden = await listed(assistance, headers_for(officer, desk.org_id))
    assert hidden.status_code == 404
    assert (await listed(ordinary, headers_for(bare, desk.org_id))).status_code == 403
    # One role is enough to give an assistance request to somebody.
    given = await async_client.put(
        f"{API}/org/requests/{assistance}/assignment",
        headers=helping,
        json={"assignee_user_id": str(desk.owner.id)},
    )
    assert given.status_code == 200, given.text
    notice = await db_async.scalar(
        select(Notification).where(Notification.recipient_user_id == desk.owner.id)
    )
    assert notice is not None
    assert "ssistance" not in notice.title + notice.body


async def test_a_hand_over_sees_that_the_match_changed(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Handing over is final, so it must be about the request the person saw."""
    desk = await open_desk(db_async, async_client)
    owner = desk.owner_headers
    first, second = await desk.request_id(), await desk.request_id()
    path = f"/found-items/{await desk.item_id()}"
    given = {"handed_over_to": "Pat Relative", "identity_checked": True}

    await desk.post(f"{path}/match", owner, {"request_id": second})
    for shown in (first, None):
        body = {**given, "matched_request_id": shown}
        refused = await desk.post(f"{path}/hand-over", owner, body)
        assert refused.status_code == 409, refused.text
    refused = await desk.post(f"{path}/unmatch", owner, {"matched_request_id": first})
    assert refused.status_code == 409, refused.text

    base = f"{API}/org/requests/{second}"
    before = (await async_client.get(base, headers=owner)).json()
    assert len(before["found_item_ids"]) == 1
    assert before["collected_item_ids"] == []
    body = {**given, "matched_request_id": second}
    done = await desk.post(f"{path}/hand-over", owner, body)
    assert done.status_code == 200, done.text
    after = (await async_client.get(base, headers=owner)).json()
    assert after["collected_item_ids"] == before["found_item_ids"]


async def test_hand_over_checks_the_originating_request(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    other, matched = await desk.request_id(), await desk.request_id()
    path = f"/found-items/{await desk.item_id()}"
    owner = desk.owner_headers
    given = {"handed_over_to": "Pat Relative", "identity_checked": True}
    assert (
        await desk.post(
            f"{path}/hand-over", owner, {**given, "origin_request_id": other}
        )
    ).status_code == 409
    assert (
        await desk.post(f"{path}/match", owner, {"request_id": matched})
    ).status_code == 200
    body = {**given, "matched_request_id": matched, "origin_request_id": other}
    refused = await desk.post(f"{path}/hand-over", owner, body)
    assert refused.status_code == 409, refused.text
    done = await desk.post(
        f"{path}/hand-over", owner, {**body, "origin_request_id": matched}
    )
    assert done.status_code == 200, done.text


async def test_note_retry_records_one_note(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    base = f"/requests/{await desk.request_id()}"
    headers = {**desk.owner_headers, "Idempotency-Key": str(uuid.uuid4())}
    body = {"text": "They phoned."}
    first = await desk.post(f"{base}/notes", headers, body)
    assert first.status_code == 201, first.text
    again = await desk.post(f"{base}/notes", headers, body)
    assert again.status_code == 201, again.text
    assert again.headers["Idempotency-Replayed"] == "true"
    notes = [
        line["text"] for line in again.json()["history"] if line["action"] == "note"
    ]
    assert notes == [body["text"]]
    changed = await desk.post(f"{base}/notes", headers, {"text": "Try again later."})
    assert changed.status_code == 409, changed.text


@pytest.mark.parametrize(
    ("opened_at", "seconds_ahead"),
    [
        ("2026-12-28T12:00:00.123Z", 0),
        ("2026-12-28T16:00:00.123+04:00", 0),
        ("2026-12-28T12:00:00.123", 0),
        ("2026-12-28T12:00:00.123Z", 120),
    ],
    ids=["page-utc", "offset", "no-zone", "two-minutes-ahead"],
)
async def test_an_expired_note_form_cannot_recreate_its_note(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    opened_at: str,
    seconds_ahead: int,
) -> None:
    desk = await open_desk(db_async, async_client)
    base = f"/requests/{await desk.request_id()}"
    opened = datetime(2026, 12, 28, 12, microsecond=123000, tzinfo=UTC).replace(
        tzinfo=None
    )
    monkeypatch.setattr(
        router, "utc_now", lambda: opened - timedelta(seconds=seconds_ahead)
    )
    headers = {**desk.owner_headers, "Idempotency-Key": str(uuid.uuid4())}
    body = {"text": "They phoned.", "opened_at": opened_at}
    first = await desk.post(f"{base}/notes", headers, body)
    assert first.status_code == 201, first.text
    expires = opened + idempotency.TTL
    monkeypatch.setattr(router, "utc_now", lambda: expires - timedelta(seconds=1))
    replay = await desk.post(f"{base}/notes", headers, body)
    assert replay.status_code == 201, replay.text
    assert replay.headers["Idempotency-Replayed"] == "true"
    monkeypatch.setattr(router, "utc_now", lambda: expires)
    refused = await desk.post(f"{base}/notes", headers, body)
    assert refused.status_code == 422, refused.text
    assert "notes first" in refused.json()["detail"]
    current = await async_client.get(f"{API}/org{base}", headers=desk.owner_headers)
    assert current.json()["history"] == first.json()["history"]


async def test_a_note_form_more_than_two_minutes_ahead_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    desk = await open_desk(db_async, async_client)
    base = f"/requests/{await desk.request_id()}"
    now = datetime(2026, 12, 28, 12, tzinfo=UTC).replace(tzinfo=None)
    monkeypatch.setattr(router, "utc_now", lambda: now)
    headers = {**desk.owner_headers, "Idempotency-Key": str(uuid.uuid4())}
    refused = await desk.post(
        f"{base}/notes",
        headers,
        {"text": "They phoned.", "opened_at": "2026-12-28T12:02:01.000Z"},
    )
    assert refused.status_code == 422, refused.text
    assert refused.json()["detail"] == "Open the request again to send this note"


def test_note_opened_at_must_fit_in_utc() -> None:
    with pytest.raises(ValidationError, match="The date is out of range"):
        RequestNoteCreate.model_validate(
            {"text": "They phoned.", "opened_at": "0001-01-01T00:00:00+04:00"}
        )


def test_note_opened_at_is_an_optional_date_time() -> None:
    schema = RequestNoteCreate.model_json_schema()
    assert schema["required"] == ["text"]
    assert schema["properties"]["opened_at"]["anyOf"] == [
        {"type": "string", "format": "date-time"},
        {"type": "null"},
    ]


@pytest.mark.parametrize("send_opened_at", [True, False], ids=["with-time", "legacy"])
async def test_a_found_item_sent_twice_is_one_item(
    async_client: httpx.AsyncClient, db_async: AsyncSession, send_opened_at: bool
) -> None:
    desk = await open_desk(db_async, async_client)
    headers = {**desk.owner_headers, "Idempotency-Key": str(uuid.uuid4())}
    body = dict(ITEM)
    if send_opened_at:
        body["opened_at"] = router.utc_now().replace(tzinfo=UTC).isoformat()
    first = await desk.post("/found-items", headers, body)
    again = await desk.post("/found-items", headers, body)
    assert (first.status_code, again.status_code) == (201, 201)
    assert first.json() == again.json()
    assert again.headers["Idempotency-Replayed"] == "true"
    listed = await async_client.get(f"{API}/org/found-items", headers=headers)
    assert [item["id"] for item in listed.json()["data"]] == [first.json()["id"]]
    other = await desk.post("/found-items", headers, {**body, "category": "keys"})
    assert other.status_code == 409


@pytest.mark.parametrize(
    "seconds_ahead", [0, 120], ids=["same-time", "two-minutes-ahead"]
)
async def test_an_expired_found_item_form_cannot_create_a_duplicate(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    seconds_ahead: int,
) -> None:
    desk = await open_desk(db_async, async_client)
    opened = datetime(2026, 12, 28, 12, tzinfo=UTC).replace(tzinfo=None)
    monkeypatch.setattr(
        router, "utc_now", lambda: opened - timedelta(seconds=seconds_ahead)
    )
    headers = {**desk.owner_headers, "Idempotency-Key": str(uuid.uuid4())}
    body = {**ITEM, "opened_at": opened.replace(tzinfo=UTC).isoformat()}
    first = await desk.post("/found-items", headers, body)
    assert first.status_code == 201, first.text
    expires = opened + idempotency.TTL
    monkeypatch.setattr(router, "utc_now", lambda: expires - timedelta(seconds=1))
    retry = await desk.post("/found-items", headers, body)
    assert retry.status_code == 201, retry.text
    assert retry.headers["Idempotency-Replayed"] == "true"
    assert retry.json() == first.json()
    monkeypatch.setattr(router, "utc_now", lambda: expires)
    expired = await desk.post("/found-items", headers, body)
    assert expired.status_code == 422, expired.text
    assert "Check the found items list first" in expired.json()["detail"]
    listed = await async_client.get(f"{API}/org/found-items", headers=headers)
    assert [item["id"] for item in listed.json()["data"]] == [first.json()["id"]]


async def test_a_found_item_form_more_than_two_minutes_ahead_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    desk = await open_desk(db_async, async_client)
    now = datetime(2026, 12, 28, 12, tzinfo=UTC).replace(tzinfo=None)
    monkeypatch.setattr(router, "utc_now", lambda: now)
    headers = {**desk.owner_headers, "Idempotency-Key": str(uuid.uuid4())}
    body = {**ITEM, "opened_at": "2026-12-28T12:02:01.000Z"}
    refused = await desk.post("/found-items", headers, body)
    assert refused.status_code == 422, refused.text
    assert (
        refused.json()["detail"]
        == "Open the found items list again to record this item"
    )


async def test_who_may_assign_also_reads_the_teams(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    headers = await desk.member("requests-assistance")
    assert (
        await async_client.get(f"{API}/org/settings", headers=headers)
    ).status_code == 403
    url = f"{API}/org/requests/{await desk.request_id('assistance')}/assignees"
    listed = await async_client.get(url, headers=headers)
    assert listed.json()["teams"] == ["Terminal desk"]


async def test_the_staff_mail_cannot_give_an_assistance_request_away(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    sent = await desk.send("assistance")
    notice = await db_async.scalar(
        select(OutboundEmail).where(
            OutboundEmail.organisation_id == desk.org_id,
            OutboundEmail.dedupe_key.startswith("request-notice:"),
        )
    )
    assert notice is not None
    held = f"{notice.subject} {notice.html} {json.dumps(notice.props)}"
    assert sent.json()["reference"] not in held


def _seen(request: dict[str, Any]) -> dict[str, Any]:
    return {
        "history": len(request["history"]),
        "found_item_ids": request["found_item_ids"],
        "collected_item_ids": request["collected_item_ids"],
    }


async def test_approval_replay_does_not_undo_reopening(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    address = "filming-replay@example.com"
    base = f"/requests/{await desk.request_id('filming', email=address)}"
    url, owner = f"{API}/org{base}", desk.owner_headers
    before = (await async_client.get(url, headers=owner)).json()
    approval = {**REASON, "seen": _seen(before)}
    approved = await desk.post(f"{base}/approve", owner, approval)
    assert approved.status_code == 200, approved.text
    reopened = await desk.post(
        f"{base}/reopen",
        owner,
        {"reason": "Please review again.", "seen": _seen(approved.json())},
    )
    assert reopened.status_code == 200, reopened.text
    replay = await desk.post(f"{base}/approve", owner, approval)
    assert replay.status_code == 200, replay.text
    assert replay.json() == reopened.json()
    stale = await desk.post(
        f"{base}/approve", owner, {**approval, "answer": "Different answer."}
    )
    assert stale.status_code == 409, stale.text
    assert stale.json()["detail"] == service.CHANGED
    assert (await async_client.get(url, headers=owner)).json() == reopened.json()


async def test_assignment_replay_does_not_replace_a_newer_assignee(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    url = f"{API}/org/requests/{await desk.request_id()}"
    owner = desk.owner_headers
    bob, carol = [await make_user(db_async) for _ in range(2)]
    for colleague in (bob, carol):
        await desk.join(colleague, "requests-officer")
    before = (await async_client.get(url, headers=owner)).json()
    to_bob = {"seen": _seen(before), "assignee_user_id": str(bob.id)}
    first = await async_client.put(f"{url}/assignment", headers=owner, json=to_bob)
    assert first.status_code == 200, first.text
    again = await async_client.put(f"{url}/assignment", headers=owner, json=to_bob)
    assert again.json() == first.json()
    to_carol = {"seen": _seen(first.json()), "assignee_user_id": str(carol.id)}
    newer = await async_client.put(f"{url}/assignment", headers=owner, json=to_carol)
    assert newer.status_code == 200, newer.text
    replay = await async_client.put(f"{url}/assignment", headers=owner, json=to_bob)
    assert replay.status_code == 200, replay.text
    assert replay.json() == newer.json()
    stale = await async_client.put(
        f"{url}/assignment", headers=owner, json={**to_carol, "seen": _seen(before)}
    )
    assert stale.status_code == 409, stale.text
    assert stale.json()["detail"] == service.CHANGED
    notified = await db_async.scalars(
        select(Notification.recipient_user_id).where(
            Notification.recipient_user_id.in_([bob.id, carol.id])
        )
    )
    assert sorted(notified) == sorted([bob.id, carol.id])


async def test_two_people_at_once_cannot_both_go_through(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    url = f"{API}/org/requests/{await desk.request_id()}"
    people = [desk.owner_headers, await desk.member("requests-officer")]
    seen = _seen((await async_client.get(url, headers=people[0])).json())
    body = {"team": "Terminal desk", "seen": seen}
    answers = await asyncio.gather(
        *(
            async_client.put(f"{url}/assignment", headers=who, json=body)
            for who in people
        )
    )
    assert sorted(answer.status_code for answer in answers) == [200, 409]
    after = (await async_client.get(url, headers=people[0])).json()
    assert [line["action"] for line in after["history"]] == ["received", "assigned"]


@pytest.mark.parametrize("step", ["start", "take", "notes", "wait"])
async def test_request_write_builds_the_reply_before_grant_expires(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    step: str,
) -> None:
    desk = await open_desk(db_async, async_client)
    request_id = await desk.request_id("assistance")
    url = f"{API}/org/requests/{request_id}"
    owner = desk.owner_headers
    if step == "wait":
        await desk.post(f"/requests/{request_id}/start", owner)
    original_commit = AsyncSession.commit
    original_visible_kinds = service.visible_kinds
    committed = False

    async def commit(session):
        nonlocal committed
        await original_commit(session)
        committed = True

    async def visible_kinds(session, membership):
        kinds = await original_visible_kinds(session, membership)
        return kinds - {"assistance"} if committed else kinds

    before = (await async_client.get(url, headers=owner)).json()
    monkeypatch.setattr(AsyncSession, "commit", commit)
    monkeypatch.setattr(service, "visible_kinds", visible_kinds)
    if step == "take":
        reply = await async_client.put(
            f"{url}/assignment",
            headers=owner,
            json={"take": True, "seen": _seen(before)},
        )
    else:
        body = {
            "start": {"seen": _seen(before)},
            "notes": {"text": "They phoned."},
            "wait": {"answer": "Please call the airport desk."},
        }[step]
        headers = {**owner, "Idempotency-Key": str(uuid.uuid4())}
        reply = await desk.post(f"/requests/{request_id}/{step}", headers, body)
    assert reply.status_code == (201 if step == "notes" else 200), reply.text
    assert (
        reply.json()["history"][-1]["action"]
        == {
            "start": "started",
            "take": "started",
            "notes": "note",
            "wait": "waiting",
        }[step]
    )
    assert committed
    assert (await async_client.get(url, headers=owner)).status_code == 404


async def test_take_rolls_back_assignment_if_start_fails(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    desk = await open_desk(db_async, async_client)
    url = f"{API}/org/requests/{await desk.request_id()}"
    owner = desk.owner_headers
    before = await async_client.put(
        f"{url}/assignment", headers=owner, json={"team": "Terminal desk"}
    )
    assert before.status_code == 200, before.text

    def refuse_start(_session, request, _context):
        assert request.assignee_user_id == desk.owner.id
        assert request.state == "new"
        raise service.RequestConflictError("Start refused")

    monkeypatch.setattr(service, "_start_work", refuse_start)
    refused = await async_client.put(
        f"{url}/assignment",
        headers=owner,
        json={"take": True, "seen": _seen(before.json())},
    )
    assert refused.status_code == 409, refused.text
    after = await async_client.get(url, headers=owner)
    assert after.json() == before.json()


async def test_a_take_retry_neither_reassigns_nor_takes_work_back(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    url = f"{API}/org/requests/{await desk.request_id()}"
    owner = desk.owner_headers
    colleague = await make_user(db_async)
    await desk.join(colleague, "requests-officer")
    before = (await async_client.get(url, headers=owner)).json()
    assert (
        await async_client.post(
            f"{url}/notes", headers=owner, json={"text": "They phoned."}
        )
    ).status_code == 201
    stale_take = {"take": True, "seen": _seen(before)}
    stale = await async_client.put(f"{url}/assignment", headers=owner, json=stale_take)
    assert stale.status_code == 409, stale.text
    current = (await async_client.get(url, headers=owner)).json()
    take = {"take": True, "seen": _seen(current)}
    first, again = await asyncio.gather(
        async_client.put(f"{url}/assignment", headers=owner, json=take),
        async_client.put(f"{url}/assignment", headers=owner, json=take),
    )
    assert first.status_code == 200, first.text
    assert again.status_code == 200, again.text
    assert again.json() == first.json()

    assigned = await async_client.put(
        f"{url}/assignment", headers=owner, json={"assignee_user_id": str(colleague.id)}
    )
    assert assigned.status_code == 200, assigned.text
    replay = await async_client.put(f"{url}/assignment", headers=owner, json=take)
    assert replay.status_code == 200, replay.text
    assert replay.json() == assigned.json()


async def test_taking_without_progress_permission_only_assigns(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    user = await make_user(db_async)
    await desk.join(user, "requests-manager")
    url = f"{API}/org/requests/{await desk.request_id()}"
    owner = desk.owner_headers
    seen = _seen((await async_client.get(url, headers=owner)).json())
    taken = await async_client.put(
        f"{url}/assignment",
        headers=headers_for(user, desk.org_id),
        json={"take": True, "seen": seen},
    )
    assert taken.status_code == 200, taken.text
    assert taken.json()["assignee_user_id"] == str(user.id)
    assert taken.json()["state"] == "new"


async def test_start_checks_the_assignee_shown(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    base = f"/requests/{await desk.request_id()}"
    url, owner = f"{API}/org{base}", desk.owner_headers
    colleague = await make_user(db_async)
    await desk.join(colleague, "requests-officer")
    shown = (await async_client.get(url, headers=owner)).json()
    saved = await async_client.put(
        f"{url}/assignment", headers=owner, json={"assignee_user_id": str(colleague.id)}
    )
    assert saved.status_code == 200, saved.text
    refused = await desk.post(
        f"{base}/start", owner, {"seen": {**_seen(shown), "assignee_user_id": None}}
    )
    assert refused.status_code == 409, refused.text
    fresh = _seen(saved.json())
    wrong_assignee = await desk.post(
        f"{base}/start", owner, {"seen": {**fresh, "assignee_user_id": None}}
    )
    assert wrong_assignee.status_code == 409, wrong_assignee.text
    started = await desk.post(f"{base}/start", owner, {"seen": fresh})
    assert started.status_code == 200, started.text


async def test_reassignment_during_read_cannot_bless_the_old_assignee(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    desk = await open_desk(db_async, async_client)
    url = f"{API}/org/requests/{await desk.request_id()}"
    owner = desk.owner_headers
    colleague = await make_user(db_async)
    await desk.join(colleague, "requests-officer")
    officer = headers_for(colleague, desk.org_id)
    armed = True

    async def reassign_after_request_read(statement):
        nonlocal armed
        if not armed or not getattr(statement, "is_select", False):
            return
        columns = getattr(statement, "column_descriptions", ())
        if not any(column.get("entity") is SenderRequest for column in columns):
            return
        armed = False
        reassigned = await async_client.put(
            f"{url}/assignment",
            headers=officer,
            json={"assignee_user_id": str(colleague.id)},
        )
        assert reassigned.status_code == 200, reassigned.text

    # Pause the first session after the query returned, before it can read another snapshot.
    scalar, execute = AsyncSession.scalar, AsyncSession.execute

    async def scalar_then_reassign(session, statement, *args, **kwargs):
        value = await scalar(session, statement, *args, **kwargs)
        await reassign_after_request_read(statement)
        return value

    async def execute_then_reassign(session, statement, *args, **kwargs):
        value = await execute(session, statement, *args, **kwargs)
        await reassign_after_request_read(statement)
        return value

    with monkeypatch.context() as hook:
        hook.setattr(AsyncSession, "scalar", scalar_then_reassign)
        hook.setattr(AsyncSession, "execute", execute_then_reassign)
        shown = (await async_client.get(url, headers=owner)).json()
    assert not armed
    assert shown["assignee_user_id"] is None
    assert [line["action"] for line in shown["history"]] == ["received"]
    refused = await async_client.put(
        f"{url}/assignment",
        headers=owner,
        json={"assignee_user_id": None, "seen": _seen(shown)},
    )
    assert refused.status_code == 409, refused.text


@pytest.mark.parametrize("path", ["start", "wait", "complete", "decline"])
async def test_a_step_retries_once_and_refuses_after_any_newer_note(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str
) -> None:
    desk = await open_desk(db_async, async_client)
    owner, officer = desk.owner_headers, await desk.member("requests-officer")
    base = f"/requests/{await desk.request_id()}"
    url = f"{API}/org{base}"
    text = {} if path == "start" else REASON
    seen = _seen((await async_client.get(url, headers=owner)).json())

    await desk.post(f"{base}/notes", officer, {"text": "They phoned"})
    refused = await desk.post(f"{base}/{path}", owner, {**text, "seen": seen})
    assert refused.status_code == 409, refused.text
    seen = _seen((await async_client.get(url, headers=owner)).json())
    await desk.post(f"{base}/notes", owner, {"text": "I phone back"})

    item = f"/found-items/{await desk.item_id()}"
    await desk.post(f"{item}/match", officer, {"request_id": url.rsplit("/", 1)[1]})
    refused = await desk.post(f"{base}/{path}", owner, {**text, "seen": seen})
    assert refused.status_code == 409, refused.text
    await desk.post(f"{item}/unmatch", officer)
    refused = await desk.post(f"{base}/{path}", owner, {**text, "seen": seen})
    assert refused.status_code == 409, refused.text
    assert refused.json()["detail"] == service.CHANGED
    fresh = (await async_client.get(url, headers=owner)).json()
    body = {**text, "seen": _seen(fresh)}
    done = await desk.post(f"{base}/{path}", owner, body)
    assert done.status_code == 200, done.text
    retry = await desk.post(f"{base}/{path}", owner, body)
    assert retry.status_code == 200, retry.text
    assert retry.json() == done.json()


@pytest.mark.parametrize("path", ["approve", "reject", "reopen"])
async def test_a_decision_and_a_reopening_stop_too(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str
) -> None:
    desk = await open_desk(db_async, async_client)
    owner = desk.owner_headers
    base = f"/requests/{await desk.request_id('filming')}"
    if path == "reopen":
        await desk.post(f"{base}/reject", owner, REASON)
    read = await async_client.get(f"{API}/org{base}", headers=owner)
    await desk.post(f"{base}/notes", owner, {"text": "They phoned"})
    text = {"reason": "They wrote again"} if path == "reopen" else REASON
    body = {**text, "seen": _seen(read.json())}
    refused = await desk.post(f"{base}/{path}", owner, body)
    assert refused.status_code == 409, refused.text
    fresh = (await async_client.get(f"{API}/org{base}", headers=owner)).json()
    body["seen"] = _seen(fresh)
    done = await desk.post(f"{base}/{path}", owner, body)
    assert done.status_code == 200, done.text
    retry = await desk.post(f"{base}/{path}", owner, body)
    assert retry.status_code == 200, retry.text
    assert retry.json() == done.json()


async def test_a_compact_item_snapshot_refuses_a_later_hand_over(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    owner = desk.owner_headers
    request_id = await desk.request_id()
    item_id = await desk.item_id()
    base, item = f"/requests/{request_id}", f"/found-items/{item_id}"
    await desk.post(f"{item}/match", owner, {"request_id": request_id})
    detail = (await async_client.get(f"{API}/org{base}", headers=owner)).json()
    seen = {
        "history": len(detail["history"]),
        "found_item_ids": [],
        "collected_item_ids": [],
        "items_fingerprint": hashlib.sha256(f"{item_id}/".encode()).hexdigest(),
    }
    given = {"handed_over_to": "Pat Relative", "identity_checked": True}
    assert (await desk.post(f"{item}/hand-over", owner, given)).status_code == 200
    refused = await desk.post(f"{base}/start", owner, {"seen": seen})
    assert refused.status_code == 409, refused.text
    assert refused.json()["detail"] == service.CHANGED

    seen["items_fingerprint"] = hashlib.sha256(
        f"{item_id}/{item_id}".encode()
    ).hexdigest()
    started = await desk.post(f"{base}/start", owner, {"seen": seen})
    assert started.status_code == 200, started.text


async def test_an_answer_stops_after_a_hand_over(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """The item was matched before the page was read, so only its state tells."""
    desk = await open_desk(db_async, async_client)
    owner, officer = desk.owner_headers, await desk.member("requests-officer")
    request_id = await desk.request_id()
    base, item = f"/requests/{request_id}", f"/found-items/{await desk.item_id()}"
    await desk.post(f"{item}/match", officer, {"request_id": request_id})
    seen = _seen((await async_client.get(f"{API}/org{base}", headers=owner)).json())
    given = {"handed_over_to": "Pat Relative", "identity_checked": True}
    assert (await desk.post(f"{item}/hand-over", officer, given)).status_code == 200
    refused = await desk.post(f"{base}/decline", owner, {**REASON, "seen": seen})
    assert refused.status_code == 409, refused.text


async def test_undoing_a_match_waits_for_an_answer_on_the_request(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    request_id = await desk.request_id()
    item = f"/found-items/{await desk.item_id()}"
    await desk.post(f"{item}/match", desk.owner_headers, {"request_id": request_id})
    await db_async.scalar(
        select(SenderRequest.id).where(SenderRequest.id == request_id).with_for_update()
    )
    undo = asyncio.create_task(desk.post(f"{item}/unmatch", desk.owner_headers))
    done, _ = await asyncio.wait({undo}, timeout=1)
    assert not done
    await db_async.rollback()
    assert (await undo).status_code == 200


async def test_of_two_saves_at_once_the_later_one_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client, open_kinds=("feedback",))
    url, owner = f"{API}/org/settings", desk.owner_headers
    seen = (await async_client.get(url, headers=owner)).json()
    del seen["can_change"]
    closed = {**seen, "open_kinds": [], "seen": seen}
    renamed = {**seen, "teams": ["Ramp"], "seen": seen}
    answers = await asyncio.gather(
        async_client.put(url, headers=owner, json=closed),
        async_client.put(url, headers=owner, json=renamed),
    )
    assert sorted(answer.status_code for answer in answers) == [200, 409]
    # The form that was closed stays closed, or the other change stands alone.
    now = (await async_client.get(url, headers=owner)).json()
    del now["can_change"]
    assert now in ({**seen, "open_kinds": []}, {**seen, "teams": ["Ramp"]})
    # The one that was saved may come again: its answer can be lost on the way.
    again = await async_client.put(url, headers=owner, json={**now, "seen": seen})
    assert again.status_code == 200, again.text


async def test_competing_first_settings_saves_create_one_row(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    fresh = await open_desk(db_async, async_client, open_kinds=None)
    assert await db_async.get(RequestSettings, fresh.org_id) is None
    url, headers = f"{API}/org/settings", fresh.owner_headers
    seen = (await async_client.get(url, headers=headers)).json()
    del seen["can_change"]
    choices = [{"open_kinds": ["feedback"]}, {"teams": ["Ramp"]}]
    answers = await asyncio.gather(
        *(
            async_client.put(
                url, headers=headers, json={**seen, **choice, "seen": seen}
            )
            for choice in choices
        )
    )
    assert sorted(answer.status_code for answer in answers) == [200, 409]
    now = (await async_client.get(url, headers=headers)).json()
    del now["can_change"]
    winner = next(
        choice
        for choice, answer in zip(choices, answers, strict=True)
        if answer.status_code == 200
    )
    assert now == {**seen, **winner}


async def test_a_new_place_does_not_overwrite_one_that_was_not_seen(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    officer = await desk.member("requests-officer")
    url = f"{API}/org/found-items/{await desk.item_id()}"

    async def move(**body: object) -> httpx.Response:
        return await async_client.patch(url, headers=officer, json=body)

    shelf = {"storage_place": ITEM["storage_place"]}
    assert (await move(storage_place="Safe", seen=shelf)).status_code == 200
    # Sent again after a lost answer.
    assert (await move(storage_place="Safe", seen=shelf)).status_code == 200
    late = await move(storage_place="Desk", seen=shelf)
    assert late.status_code == 409
    assert (await async_client.get(url, headers=officer)).json()[
        "storage_place"
    ] == "Safe"
    # Another field is another change, also when the page showed the old place.
    other = await move(
        description="Blue backpack, red tag",
        seen={**shelf, "description": ITEM["description"]},
    )
    assert other.status_code == 200, other.text


async def test_a_reader_is_told_whether_the_items_can_be_opened(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    request_id = await desk.request_id()
    for role, opens in (("requests-officer", True), ("requests-approver", False)):
        headers = await desk.member(role)
        read = await async_client.get(
            f"{API}/org/requests/{request_id}", headers=headers
        )
        assert read.json()["can_open_found_items"] is opens
        items = await async_client.get(f"{API}/org/found-items", headers=headers)
        assert (items.status_code == 200) is opens
