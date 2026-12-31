import asyncio
from datetime import timedelta
from uuid import uuid4

import pytest
from sqlalchemy import select

from src.fleet import reminders
from src.fleet.models import Key
from src.notifications.models import Notification
from src.organisations import service
from src.organisations.models import Membership, MembershipRole
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.organisations.support import headers_for
from tests.utils.lock_waits import wait_until_blocked

from .support import API, GUEST, World, phone


async def offer(w: World) -> str:
    path = await w.key()
    due = (utc_now() - timedelta(hours=1)).isoformat()
    await w.call(
        path + "/sign-out", phone(holder_user_id=str(w.driver.id), due_back_at=due)
    )
    event = await w.call(
        path + "/hand-over", phone(holder_user_id=str(w.manager.id)), by=w.driver
    )
    assert event["action"] == "offered"
    assert event["offered_to"] == str(w.manager.id)
    assert event["holder_user_id"] == str(w.driver.id)
    return path


async def test_offer_keeps_loan_and_deadline(w: World) -> None:
    path = await offer(w)
    now = utc_now()
    before = await w.call(path)
    incoming = (await w.call("/keys/mine", by=w.manager))["data"][0]
    outgoing = (await w.call("/keys/mine", by=w.driver))["data"][0]
    assert incoming["offered_to_me"]
    assert not outgoing["offered_to_me"]
    assert outgoing["opens"] is None
    for row in (
        incoming,
        outgoing,
        before,
        (await w.call("/keys?overdue=true"))["data"][0],
    ):
        assert row["holder_user_id"] == str(w.driver.id)
        assert row["offered_to"] == str(w.manager.id)
        assert row["offered_at"]
        assert row["status"] == "out"
        assert row["overdue"]
    assert (await w.call("/keys/mine"))["count"] == 0
    assert all(
        e["holder_user_id"] == str(w.driver.id)
        for e in (await w.call(path + "/history"))["data"]
    )
    assert await reminders.sweep(w.db, now) == 3
    assert await w.db.scalar(
        select(Notification.id).where(
            Notification.event_key == "fleet.key_overdue",
            Notification.recipient_user_id == w.driver.id,
        )
    )
    reply = {
        "client_key": str(uuid4()),
        "loan_id": before["loan_id"],
        "offer_id": before["offer_id"],
    }
    accepted = await w.call(path + "/accept", reply, by=w.manager)
    assert accepted["action"] == "handed_over"
    assert accepted["holder_user_id"] == str(w.manager.id)
    await w.call(path + "/decline", reply, by=w.manager, code=409)
    current = await w.call(path)
    assert current["offered_at"] is current["offered_to"] is None
    assert current["holder_user_id"] == str(w.manager.id)
    assert current["overdue"]
    for field in ("out_since", "due_back_at", "signed_out_by"):
        assert current[field] == before[field]
    assert await reminders.sweep(w.db, now) == 0
    bells = (
        await w.db.scalars(
            select(Notification).where(
                Notification.event_key.in_(("fleet.offered", "fleet.taken_over"))
            )
        )
    ).all()
    assert {(b.recipient_user_id, b.title) for b in bells} == {
        (w.manager.id, "A key is offered to you"),
        (w.driver.id, "Key taken over"),
    }
    assert all("Key 12" in b.body and "Private" not in b.body for b in bells)


async def test_replace_decline_withdraw(w: World) -> None:
    path = await offer(w)
    for action, user in (
        ("accept", w.owner),
        ("decline", w.driver),
        ("withdraw", w.manager),
    ):
        error = await w.call(
            path + "/" + action, await w.offer(path), by=user, code=409
        )
        assert str(w.manager.id) not in str(error)
    for action, actor in (("decline", w.owner), ("withdraw", w.driver)):
        await w.call(
            path + "/hand-over", phone(holder_user_id=str(w.owner.id)), by=w.driver
        )
        assert (await w.call("/keys/mine", by=w.manager))["count"] == 0
        await w.call(path + "/accept", await w.offer(path), by=w.manager, code=409)
        body = await w.offer(path)
        result = await w.call(path + "/" + action, body, by=actor)
        assert result == await w.call(path + "/" + action, body, by=actor)
        assert result["action"] == ("declined" if action == "decline" else "withdrawn")
        assert result["offered_to"] == str(w.owner.id)
        assert result["holder_user_id"] == str(w.driver.id)
        assert (await w.call(path))["offered_to"] is None
        await w.call(path + "/accept", await w.offer(path), code=409)
    assert (
        await w.db.scalars(
            select(Notification.recipient_user_id).where(
                Notification.event_key == "fleet.declined"
            )
        )
    ).one() == w.driver.id


async def test_office_and_contractor(w: World) -> None:
    path = await offer(w)
    immediate = await w.call(
        path + "/hand-over", await w.loan(path, holder_user_id=str(w.owner.id))
    )
    assert immediate["action"] == "handed_over"
    assert (await w.call(path))["offered_to"] is None
    await w.call(path + "/accept", await w.offer(path), by=w.manager, code=409)
    await w.call(path + "/hand-over", phone(holder_user_id=str(w.driver.id)))
    incoming = (await w.call("/keys/mine", by=w.driver))["data"][0]
    assert incoming["offered_to_me"]
    assert incoming["opens"] is None
    assert incoming["holder_user_id"] == str(w.owner.id)
    event = await w.call(path + "/hand-over", await w.loan(path, **GUEST))
    assert event["action"] == "handed_over"
    await w.call(path + "/accept", await w.offer(path), by=w.driver, code=409)


async def test_member_without_role_and_departed_recipient(w: World) -> None:
    path = await offer(w)
    user = await make_user(w.db)
    await service.add_member(
        w.db, organisation_id=w.org, user_id=user.id, role=MembershipRole.MEMBER
    )
    await w.db.commit()
    await w.call(path + "/accept", await w.offer(path), by=user, code=409)
    await w.call(path + "/decline", await w.offer(path), by=user, code=409)
    assert (await w.call("/keys/mine", by=user))["count"] == 0
    await w.call(path + "/hand-over", phone(holder_user_id=str(user.id)), by=w.driver)
    mine = await w.call("/keys/mine", by=user)
    assert mine["count"] == 1
    assert mine["data"][0]["offered_to_me"]
    assert mine["data"][0]["opens"] is None
    await w.call("/keys", by=user, code=403)
    await w.call(path + "/withdraw", await w.offer(path), by=user, code=403)
    await w.call(path + "/decline", await w.offer(path), by=user)
    assert (await w.call("/keys/mine", by=user))["count"] == 0
    await w.call(
        path + "/hand-over", phone(holder_user_id=str(w.manager.id)), by=w.driver
    )
    member = await w.db.scalar(
        select(Membership.id).where(
            Membership.organisation_id == w.org, Membership.user_id == w.manager.id
        )
    )
    response = await w.client.delete(
        f"/api/v1/organisations/{w.org}/members/{member}",
        headers=headers_for(w.owner, w.org),
    )
    assert response.status_code == 204
    await w.call(path + "/accept", await w.offer(path), by=w.manager, code=404)
    assert (await w.call(path))["holder_user_id"] == str(w.driver.id)
    await w.call(path + "/hand-over", phone(holder_user_id=str(user.id)), by=w.driver)
    await w.call(path + "/accept", await w.offer(path), by=user)
    held = (await w.call("/keys/mine", by=user))["data"][0]
    assert not held["offered_to_me"]
    assert held["loan_id"] == mine["data"][0]["loan_id"]
    await w.call(
        path + "/hand-over", phone(holder_user_id=str(w.driver.id)), by=user, code=403
    )
    assert (await w.call(path))["holder_user_id"] == str(user.id)
    await w.call(path + "/take-back", await w.custody(path))
    assert (await w.call("/keys/mine", by=user))["count"] == 0


async def test_recipient_deactivated_while_acceptance_waits(w: World) -> None:
    path = await offer(w)
    await w.db.scalar(select(Key).where(Key.organisation_id == w.org).with_for_update())
    reply = await w.offer(path)
    pending = asyncio.create_task(
        w.client.post(
            API + path + "/accept", headers=headers_for(w.manager, w.org), json=reply
        )
    )
    try:
        await wait_until_blocked()
        w.manager.is_active = False
    finally:
        await w.db.commit()
        result = await pending
    assert result.status_code == 409
    assert (await w.call(path))["holder_user_id"] == str(w.driver.id)
    assert (await w.call(path + "/history"))["count"] == 2


async def test_a_return_is_from_the_person_the_desk_saw(w: World) -> None:
    path = await offer(w)
    seen = await w.custody(path)
    await w.call(path + "/accept", await w.offer(path), by=w.manager)
    refused = await w.call(path + "/take-back", seen, code=409)
    assert "passed to somebody else" in refused["detail"]
    row = await w.call(path)
    assert (row["loan_id"], row["holder_user_id"]) == (
        seen["loan_id"],
        str(w.manager.id),
    )
    await w.call(path + "/take-back", await w.custody(path))
    row = await w.call(path)
    assert (row["status"], row["custody_id"]) == ("in", None)


async def test_loss_cancels_offer(w: World) -> None:
    path = await offer(w)
    seen = await w.offer(path)
    await w.call(path + "/lost", await w.loan(path, reason="Missing."))
    row = await w.call(path)
    assert row["offered_to"] is row["offered_at"] is None
    await w.call(path + "/accept", seen, by=w.manager, code=409)


@pytest.mark.parametrize("other", ["replay", "accept", "withdraw", "take-back"])
async def test_competing_responses(w: World, other: str) -> None:
    path = await offer(w)
    await w.db.scalar(select(Key).where(Key.organisation_id == w.org).with_for_update())
    reply = await w.offer(path)
    actor = (
        w.driver
        if other == "withdraw"
        else w.owner
        if other == "take-back"
        else w.manager
    )
    if other == "take-back":
        rival = await w.custody(path)
    else:
        rival = phone(loan_id=reply["loan_id"], offer_id=reply["offer_id"])
    pending = asyncio.gather(
        w.client.post(
            API + path + "/accept", headers=headers_for(w.manager, w.org), json=reply
        ),
        w.client.post(
            API + path + "/" + ("accept" if other == "replay" else other),
            headers=headers_for(actor, w.org),
            json=reply if other == "replay" else rival,
        ),
    )
    try:
        await wait_until_blocked(count=2)
    finally:
        await w.db.commit()
        first, second = await pending
    if other == "replay":
        assert first.status_code == second.status_code == 200
        assert first.json() == second.json()
    else:
        assert sorted([first.status_code, second.status_code]) == [200, 409]
    winner = (first if first.status_code == 200 else second).json()
    row = await w.call(path)
    assert row["offered_to"] is row["offered_at"] is None
    assert (row["status"], row["holder_user_id"]) == {
        "handed_over": ("out", str(w.manager.id)),
        "withdrawn": ("out", str(w.driver.id)),
        "taken_back": ("in", None),
    }[winner["action"]]
    assert (await w.call(path + "/history"))["count"] == 3
    notices = (
        await w.db.scalars(
            select(Notification.id).where(Notification.event_key == "fleet.taken_over")
        )
    ).all()
    assert len(notices) == int(winner["action"] == "handed_over")


@pytest.mark.parametrize("action", ["withdraw", "accept", "decline"])
async def test_an_old_answer_leaves_a_newer_offer_alone(w: World, action: str) -> None:
    """The same loan, the same two people, a second offer: an answer that was on its
    way since the first one is about the first one."""
    path = await offer(w)
    old = await w.offer(path)
    by = w.driver if action == "withdraw" else w.manager
    await w.call(path + "/withdraw", await w.offer(path), by=w.driver)
    second = await w.call(
        path + "/hand-over", phone(holder_user_id=str(w.manager.id)), by=w.driver
    )
    shown = await w.call(path)
    assert shown["offer_id"] == second["id"]
    refused = await w.call(path + "/" + action, old, by=by, code=409)
    assert "offer" in refused["detail"]
    now = await w.call(path)
    assert (now["offered_to"], now["offer_id"], now["holder_user_id"]) == (
        str(w.manager.id),
        second["id"],
        str(w.driver.id),
    )
    await w.call(path + "/" + action, await w.offer(path), by=by)
    assert (await w.call(path))["offer_id"] is None
