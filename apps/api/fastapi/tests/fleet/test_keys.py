import asyncio
import uuid
from typing import Any

import pytest
from sqlalchemy import select

from src.fleet.models import Key, KeyEvent
from src.notifications.models import Notification
from src.utils.datetime import utc_now
from tests.organisations.support import headers_for
from tests.utils.lock_waits import wait_until_blocked

from .support import API, GUEST, KEY, World, phone


async def test_competing_sign_out(w: World) -> None:
    path = await w.key()
    await w.db.scalar(select(Key).where(Key.organisation_id == w.org).with_for_update())
    pending = asyncio.gather(
        *(
            w.client.post(
                API + path + "/sign-out",
                headers=headers_for(u, w.org),
                json=phone(holder_user_id=str(u.id)),
            )
            for u in (w.owner, w.manager)
        )
    )
    try:
        await wait_until_blocked(count=2)
    finally:
        await w.db.commit()
        results = await pending
    assert sorted(r.status_code for r in results) == [200, 409]
    conflict = next(r.json() for r in results if r.status_code == 409)
    assert conflict["holder_user_id"] == (await w.call(path))["holder_user_id"]
    assert (await w.call(path + "/history"))["count"] == 1


async def test_replay_and_hand_over(w: World) -> None:
    path = await w.key()
    body = phone(holder_user_id=str(w.driver.id))
    await w.db.scalar(select(Key).where(Key.organisation_id == w.org).with_for_update())
    pending = asyncio.gather(
        w.call(path + "/sign-out", body), w.call(path + "/sign-out", body)
    )
    try:
        await wait_until_blocked(count=2)
    finally:
        await w.db.commit()
        first, second = await pending
    assert first == second
    await w.call(path + "/sign-out", body | {"note": "different"}, code=409)
    await w.call(
        path + "/take-back",
        await w.custody(path, client_key=body["client_key"]),
        code=409,
    )
    assert (await w.call("/keys/mine", by=w.driver))["count"] == 1
    give = phone(holder_user_id=str(w.manager.id))
    result = await w.call(path + "/hand-over", give, by=w.driver)
    assert result == await w.call(path + "/hand-over", give, by=w.driver)
    await w.call(
        path + "/hand-over", await w.loan(path, **GUEST), by=w.driver, code=403
    )
    assert result["action"] == "offered"
    assert (await w.call("/keys/mine", by=w.driver))["count"] == 1
    await w.call(path + "/accept", await w.offer(path), by=w.manager)
    assert (await w.call("/keys/mine", by=w.driver))["count"] == 0
    alerts = (
        await w.db.scalars(
            select(Notification).where(
                Notification.event_key == "fleet.offered",
                Notification.recipient_user_id == w.manager.id,
            )
        )
    ).all()
    assert len(alerts) == 1
    assert "Key 12" in alerts[0].body
    await w.call(path + "/hand-over", await w.loan(path, **GUEST))
    await w.call(path + "/take-back", await w.custody(path))
    assert first == await w.call(path + "/sign-out", body)
    assert (await w.call(path))["status"] == "in"


async def test_holder_may_only_pass_to_member_with_deadline_unchanged(w: World) -> None:
    path = await w.key()
    due = "2027-01-21T09:00:00Z"
    changed = "2027-01-22T09:00:00Z"
    await w.call(
        path + "/sign-out", phone(holder_user_id=str(w.driver.id), due_back_at=due)
    )
    handover = path + "/hand-over"
    await w.call(handover, await w.loan(path, **GUEST), by=w.driver, code=403)
    for deadline in (changed, None):
        await w.call(
            handover,
            phone(holder_user_id=str(w.manager.id), due_back_at=deadline),
            by=w.driver,
            code=403,
        )
    await w.call(
        handover, phone(holder_user_id=str(uuid.uuid4())), by=w.driver, code=422
    )
    assert (await w.call(path + "/history"))["count"] == 1
    await w.call(handover, phone(holder_user_id=str(w.manager.id)), by=w.driver)
    assert (await w.call(path))["due_back_at"] == due
    await w.grant(w.driver, "keys-officer")
    await w.call(
        handover, await w.loan(path, **GUEST, due_back_at=changed), by=w.driver
    )
    row = await w.call(path)
    assert row["due_back_at"] == changed
    assert row["holder_company"] == GUEST["holder_company"]
    assert row["offered_to"] is None


async def test_two_phones_cannot_share_a_client_key(w: World) -> None:
    path = await w.key()
    body = phone(**GUEST)
    # One phone claims the receipt, the other waits for it on the unique index.
    await w.db.scalar(select(Key).where(Key.organisation_id == w.org).with_for_update())
    pending = asyncio.gather(
        *(
            w.client.post(
                API + path + "/sign-out", headers=headers_for(actor, w.org), json=body
            )
            for actor in (w.owner, w.manager)
        )
    )
    try:
        await wait_until_blocked(count=2)
    finally:
        await w.db.commit()
        results = await pending
    assert sorted(r.status_code for r in results) == [200, 409]
    conflict = next(r.json() for r in results if r.status_code == 409)
    assert "sent before" in conflict["detail"]
    assert (await w.call(path + "/history"))["count"] == 1


async def test_holders_loss_and_retirement(w: World) -> None:
    path = await w.key()
    for fields in (
        {"holder_name": "Visitor"},
        {"holder_user_id": str(uuid.uuid4())},
        GUEST | {"holder_user_id": str(w.driver.id)},
    ):
        await w.call(path + "/sign-out", phone(**fields), code=422)
    await w.call(path + "/sign-out", phone(**GUEST))
    await w.call(path + "/retire", {"reason": "End"}, code=409)
    await w.call(path + "/lost", phone(), code=422)
    for action in ("lost", "found"):
        data = (
            await w.loan(path, reason="Missing.")
            if action == "lost"
            else await w.loan(path)
        )
        result = await w.call(path + "/" + action, data)
        assert result == await w.call(path + "/" + action, data)
    await w.call(path + "/retire", {"reason": "End"})
    await w.call("/keys", KEY | {"number": "KEY 12"}, code=409)
    assert (await w.call("/keys?status=retired"))["count"] == 1


async def test_competing_officers_cannot_overwrite_a_handover(w: World) -> None:
    path = await w.key()
    await w.call(path + "/sign-out", phone(**GUEST))
    await w.db.scalar(select(Key).where(Key.organisation_id == w.org).with_for_update())
    custody_id = (await w.call(path))["custody_id"]
    pending = asyncio.gather(
        *(
            w.client.post(
                API + path + "/hand-over",
                headers=headers_for(user, w.org),
                json=phone(custody_id=custody_id, holder_user_id=str(user.id)),
            )
            for user in (w.owner, w.manager)
        )
    )
    try:
        await wait_until_blocked(count=2)
    finally:
        await w.db.commit()
        results = await pending
    assert sorted(r.status_code for r in results) == [200, 409]
    assert (await w.call(path + "/history"))["count"] == 2


async def test_vehicle_key_and_replay_after_return(w: World) -> None:
    path = await w.vehicle()
    vehicle_id = path.split("/")[-1]
    entry = await w.call("/keys", KEY | {"vehicle_id": vehicle_id}, code=201)
    key = "/keys/" + entry["id"]
    assert (await w.call("/keys?vehicle_id=" + vehicle_id + "&q=kEy"))["count"] == 1
    await w.call(key + "/sign-out", phone(**GUEST))
    back = await w.custody(key)
    first = await w.call(key + "/take-back", back)
    assert first == await w.call(key + "/take-back", back)
    await w.call(key + "/take-back", back | {"note": "Other"}, code=409)
    await w.call(
        path + "/block", phone(client_key=back["client_key"], reason="Hold"), code=409
    )
    assert (await w.call(path))["status"] == "in_service"


async def test_stale_loan_commands(w: World) -> None:
    path = await w.key()

    async def lend_and_offer() -> None:
        await w.call(path + "/sign-out", phone(holder_user_id=str(w.driver.id)))
        await w.call(
            path + "/hand-over", phone(holder_user_id=str(w.manager.id)), by=w.driver
        )

    await lend_and_offer()
    seen = await w.call(path)
    old = {"custody_id": seen["custody_id"]}
    offer = {"loan_id": seen["loan_id"], "offer_id": seen["offer_id"]}
    await w.call(path + "/take-back", await w.custody(path))
    await lend_and_offer()
    assert seen["loan_id"] != (await w.call(path))["loan_id"]
    for action, actor, fields in (
        ("take-back", w.owner, old | {"loan_id": seen["loan_id"]}),
        ("lost", w.owner, old | {"reason": "Missing."}),
        ("hand-over", w.owner, old | GUEST),
        ("withdraw", w.driver, offer),
        ("accept", w.manager, offer),
        ("decline", w.manager, offer),
    ):
        await w.call(path + "/" + action, phone(**fields), by=actor, code=409)
    assert (await w.call(path))["offered_to"] == str(w.manager.id)
    assert (await w.call(path + "/history"))["count"] == 5


async def test_lost_in_store_and_unchanged_key(w: World) -> None:
    path = await w.key()
    for patch in ({}, {"opens": KEY["opens"]}, {"note": None}):
        await w.call(path, patch, method="PATCH")
    assert (await w.call(path + "/history"))["count"] == 0
    stale = phone(custody_id=(await w.call(path))["custody_id"], reason="Missing.")
    await w.call(path + "/lost", phone(custody_id=None, reason="Missing."))
    recovered = await w.call(path + "/found", await w.loan(path))
    await w.call(path + "/lost", stale, code=409)
    assert (await w.call(path))["custody_id"] == recovered["id"]
    await w.call(path + "/lost", await w.loan(path, reason="Missing again."))
    await w.call(path + "/found", await w.loan(path))
    await w.call(path + "/sign-out", phone(**GUEST))
    await w.call(path + "/lost", phone(custody_id=None, reason="Missing."), code=409)


async def test_base_loss_and_found_forms_still_work(w: World) -> None:
    path = await w.key()
    await w.call(path + "/sign-out", phone(**GUEST))
    key = await w.call(path)
    stale = phone(loan_id=key["loan_id"], reason="Missing.")
    await w.call(path + "/lost", phone(loan_id=key["loan_id"], reason="Missing."))
    await w.call(path + "/found", phone())
    await w.call(path + "/sign-out", phone(**GUEST))
    await w.call(path + "/lost", stale, code=409)
    assert (await w.call(path))["status"] == "out"


async def test_storage_loss_names_the_custody_after_return(w: World) -> None:
    path = await w.key()
    await w.call(path + "/sign-out", phone(**GUEST))
    await w.call(path + "/take-back", await w.custody(path))
    refused = await w.call(
        path + "/lost", phone(loan_id=None, reason="Missing"), code=409
    )
    assert "Open the key again" in refused["detail"]
    assert (await w.call(path))["status"] == "in"
    await w.call(path + "/lost", await w.loan(path, reason="Missing"))
    assert (await w.call(path))["status"] == "lost"


@pytest.mark.parametrize(
    ("step", "fields"),
    [("lost", {"reason": "Missing."}), ("hand-over", GUEST), ("found", {})],
)
async def test_base_forms_require_custody_after_a_handover(
    w: World, step: str, fields: dict[str, Any]
) -> None:
    path = await w.key()
    await w.call(path + "/sign-out", phone(holder_user_id=str(w.driver.id)))
    shown = await w.call(path)
    late = (
        phone(**fields)
        if step == "found"
        else phone(loan_id=shown["loan_id"], **fields)
    )
    await w.call(
        path + "/hand-over", await w.loan(path, holder_user_id=str(w.manager.id))
    )
    if step == "found":
        await w.call(path + "/lost", await w.loan(path, reason="Missing."))
    before = await w.call(path)
    refused = await w.call(path + "/" + step, late, code=409)
    assert refused["detail"] == "This key changed hands meanwhile. Open the key again."
    assert await w.call(path) == before
    await w.call(path + "/" + step, await w.loan(path, **fields))


async def test_an_old_api_move_updates_custody_for_the_new_api(w: World) -> None:
    path = await w.key()
    await w.call(path + "/sign-out", phone(holder_user_id=str(w.driver.id)))
    stale = await w.loan(path, reason="Missing.")
    shown = await w.call(path)
    key_id = uuid.UUID(shown["id"])
    key = await w.db.get(Key, key_id, with_for_update=True)
    assert key is not None
    key.holder_user_id = w.manager.id
    move = KeyEvent(
        organisation_id=w.org,
        key_id=key_id,
        loan_id=key.loan_id,
        holder_user_id=w.manager.id,
        action="handed_over",
        recorded_by=w.owner.id,
        recorded_at=utc_now(),
    )
    w.db.add(move)
    await w.db.commit()

    assert (await w.call(path))["custody_id"] == str(move.id)
    await w.call(path + "/lost", stale, code=409)


@pytest.mark.parametrize(
    ("step", "fields"),
    [("lost", {"reason": "Missing."}), ("hand-over", GUEST)],
)
async def test_a_late_step_does_not_undo_a_newer_handover(
    w: World, step: str, fields: dict[str, Any]
) -> None:
    """A handover keeps the loan, so the loan cannot tell the two holders apart."""
    path = await w.key()
    await w.call(path + "/sign-out", phone(holder_user_id=str(w.driver.id)))
    late = await w.loan(path, **fields)
    loan = (await w.call(path))["loan_id"]
    await w.call(
        path + "/hand-over", await w.loan(path, holder_user_id=str(w.manager.id))
    )
    refused = await w.call(path + "/" + step, late, code=409)
    assert refused["detail"] == "This key changed hands meanwhile. Open the key again."
    row = await w.call(path)
    assert (row["holder_user_id"], row["loan_id"]) == (str(w.manager.id), loan)
    await w.call(path + "/" + step, await w.loan(path, **fields))


async def test_a_late_found_does_not_end_a_newer_loss(w: World) -> None:
    path = await w.key()
    await w.call(path + "/lost", await w.loan(path, reason="First."))
    late = await w.loan(path)
    await w.call(path + "/found", await w.loan(path))
    await w.call(path + "/lost", await w.loan(path, reason="Second."))
    await w.call(path + "/found", late, code=409)
    assert (await w.call(path))["status"] == "lost"
    await w.call(path + "/found", await w.loan(path))
    assert (await w.call(path))["status"] == "in"


@pytest.mark.parametrize("sign_out_again", [False, True])
async def test_a_found_without_custody_cannot_clear_a_second_loss(
    w: World, sign_out_again: bool
) -> None:
    path = await w.key()
    await w.call(path + "/lost", await w.loan(path, reason="First."))
    late = phone()
    await w.call(path + "/found", phone())
    if sign_out_again:
        await w.call(path + "/sign-out", phone(**GUEST))
    await w.call(path + "/lost", await w.loan(path, reason="Second."))

    await w.call(path + "/found", late, code=409)
    assert (await w.call(path))["status"] == "lost"
    await w.call(path + "/found", await w.loan(path))
    assert (await w.call(path))["status"] == "in"


async def test_a_key_changed_by_somebody_else_meanwhile(w: World) -> None:
    path = await w.key()
    opened = {"note": None, "opens": KEY["opens"]}
    await w.call(path, {"note": "Spare", "seen": opened}, method="PATCH")
    late = await w.call(
        path, {"note": "Mine", "seen": opened}, method="PATCH", code=409
    )
    assert "changed the note" in late["detail"]
    await w.call(path, {"opens": "Gate 2", "seen": opened}, method="PATCH")
    # Whoever may not read what it opens replaces it, whatever stands there.
    blind = {"opens": "Gate 3", "seen": {"opens": None}}
    await w.call(path, blind, method="PATCH")
    key = await w.db.get_one(Key, uuid.UUID(path.split("/")[-1]))
    assert (key.note, key.opens) == ("Spare", "Gate 3")
