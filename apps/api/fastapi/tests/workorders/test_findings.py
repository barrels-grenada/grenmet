"""A finding and its order together: every message goes through the outbox."""

import asyncio
import uuid
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events, outbox
from src.auth import service as auth_service
from src.auth.account_deletion import AccountDeletion
from src.auth.models import User
from src.auth.shown_names import name_of
from src.database import async_session_factory
from src.notifications.models import Notification
from src.organisations.models import Membership, MembershipRole, MembershipStatus
from src.organisations.service import add_member
from src.utils.datetime import utc_now
from src.workorders.account_deletion import on_account_deleted
from src.workorders.models import WorkOrder
from tests.factories import make_user
from tests.inspections.support import grant, switch_work_orders
from tests.inspections.test_inspections import CRITERIA, Org
from tests.organisations.support import headers_for
from tests.utils.lock_waits import wait_until_blocked

pytestmark = pytest.mark.asyncio

OPEN = "workorders.open"
NEWS = "event:inspections:workorders.order_changed"
CHANGED = "event:workorders:inspections.finding_changed"
ACCEPTED = "event:workorders:inspections.finding_accepted"
SOLVED = "event:workorders:inspections.finding_solved"
ALL = (OPEN, NEWS, CHANGED, ACCEPTED, SOLVED)


class Pair:
    """One finding with a work order asked for."""

    def __init__(self, org: Org, finding: str) -> None:
        self.org, self.finding = org, finding

    async def drain(self, *topics: str) -> None:
        for _ in range(3):
            await outbox.drain(self.org.db, only_topics=topics or ALL)

    async def order(self) -> dict[str, Any]:
        found = await self.org.client.get(
            "/api/v1/workorders/org/orders", headers=self._headers(self.org.owner)
        )
        rows = found.json()["data"]
        assert len(rows) == 1, rows
        return await self._ask("GET", f"/{rows[0]['id']}")

    async def press(self, step: str, **body: Any) -> dict[str, Any]:
        order = await self.order()
        body = {"version": order["version"], **body}
        method = "PATCH" if step in ("", "/details") else "POST"
        return await self._ask(method, f"/{order['id']}{step}", body)

    async def change(self, **body: Any) -> None:
        await self.org.call("PATCH", f"/findings/{self.finding}", body)

    async def _ask(
        self, method: str, path: str, body: Any = None, by: User | None = None
    ) -> dict[str, Any]:
        found = await self.org.client.request(
            method,
            f"/api/v1/workorders/org/orders{path}",
            headers=self._headers(by or self.org.owner)
            | {"Idempotency-Key": uuid.uuid4().hex},
            json=body,
        )
        assert found.status_code == 200, found.text
        answer: dict[str, Any] = found.json()
        return answer

    def _headers(self, user: User) -> dict[str, str]:
        return headers_for(user, self.org.id)


@pytest.fixture
async def org(async_client: httpx.AsyncClient, db_async: AsyncSession) -> Org:
    integration_events.install(integration_events.catalogue())
    return await Org(async_client, db_async).make()


@pytest.fixture
async def pair(org: Org) -> Pair:
    finding = await org.failed_finding()
    await org.call("POST", f"/findings/{finding}/work-order")
    return Pair(org, finding)


async def _photo(org: Org) -> str:
    """A finished photo of the owner, who changes the findings here."""
    inspector, org.inspector = org.inspector, org.owner
    try:
        return await org.photo()
    finally:
        org.inspector = inspector


def _steps(order: dict[str, Any]) -> list[str]:
    return [step["what"] for step in order["history"]]


async def test_a_change_of_the_finding_reaches_its_order(org: Org, pair: Pair) -> None:
    await pair.drain()
    order = await pair.order()
    assert (order["priority"], order["version"]) == ("normal", 1)
    # An officer's own date stays when something else of the finding changes.
    own = (utc_now() + timedelta(days=40)).replace(microsecond=0).isoformat() + "Z"
    await pair.press("/details", due_at=own)
    solve_before = (utc_now() + timedelta(days=9)).date()
    await pair.change(solve_before=solve_before.isoformat())
    await pair.drain()
    order = await pair.order()
    assert order["due_at"].startswith((solve_before + timedelta(days=1)).isoformat())
    await pair.press("/details", due_at=own)
    photo = await _photo(org)
    await pair.change(severity="critical", photo_ids=[photo])
    await pair.drain()
    order = await pair.order()
    assert (order["priority"], order["due_at"]) == ("urgent", own)
    assert len(order["lines"]) == 2
    last = order["history"][-1]
    assert (last["what"], last["by"]) == ("finding_changed", str(org.owner.id))
    version = order["version"]
    # Words of the finding and what it has already are no news for the order.
    await pair.change(title="Another name", photo_ids=[photo], severity="critical")
    await pair.drain()
    assert (await pair.order())["version"] == version


async def test_a_change_before_the_order_exists_is_not_lost(pair: Pair) -> None:
    await pair.change(severity="high")
    # The news of the change is delivered first and finds no order.
    await pair.drain(CHANGED)
    await pair.drain(OPEN)
    assert (await pair.order())["priority"] == "normal"
    await pair.drain(NEWS)
    await pair.drain(CHANGED)
    order = await pair.order()
    assert order["priority"] == "high"
    assert _steps(order) == ["opened", "finding_changed"]


async def _close(org: Org, pair: Pair) -> None:
    """The owner does the work and somebody else confirms it."""
    await pair.drain()
    await pair.press("", assigned_to=str(org.owner.id))
    for step in ("/start", "/complete"):
        await pair.press(step)
    checker = await make_user(org.db)
    await add_member(
        org.db,
        organisation_id=org.id,
        user_id=checker.id,
        role=MembershipRole.ADMIN,
    )
    await org.db.commit()
    order = await pair.order()
    version = {"version": order["version"]}
    await pair._ask("POST", f"/{order['id']}/close", version, by=checker)


@pytest.mark.parametrize("late", [0, 1, 2])
async def test_a_change_while_the_order_was_closed_reaches_it_when_it_is_reopened(
    org: Org, pair: Pair, late: int
) -> None:
    """``late`` is how much of "done" and "closed" is heard only after the reopening."""
    await _close(org, pair)
    if late:
        news = await org.db.scalars(
            select(outbox.Outbox)
            .where(
                outbox.Outbox.topic == NEWS,
                outbox.Outbox.organisation_id == org.id,
                outbox.Outbox.status == "pending",
            )
            .order_by(outbox.Outbox.created_at)
        )
        for message in news.all()[-late:]:
            message.next_attempt_at = utc_now() + timedelta(hours=1)
        await org.db.commit()
    await pair.drain()
    await pair.change(severity="critical")
    await pair.drain()
    assert (await pair.order())["priority"] == "normal"
    await pair.press("/reopen")
    await pair.drain()
    order = await pair.order()
    assert (order["priority"], _steps(order)[-1]) == ("urgent", "finding_changed")


async def test_a_reopened_order_says_that_its_finding_was_solved(
    org: Org, pair: Pair
) -> None:
    await grant(org.db, org.id, org.plain, "inspections-supervisor")
    await _close(org, pair)
    await pair.drain()
    await org.call(
        "POST",
        f"/findings/{pair.finding}/solve",
        {"note": "Dry"},
        by=org.plain,
    )
    await pair.drain()
    assert "finding_solved" not in _steps(await pair.order())
    await pair.press("/reopen")
    await pair.drain()
    order = await pair.order()
    assert (order["status"], _steps(order)[-1]) == ("open", "finding_solved")
    # A version without news makes inspections say it again; it is noted once.
    await pair.press("/details", title="Lamp at gate 4")
    await pair.press("", team="Electrical")
    await pair.drain()
    steps = _steps(await pair.order())
    assert (steps[-1], steps.count("finding_solved")) == ("assigned", 1)


@pytest.mark.parametrize("unheard", [False, True])
async def test_solution_delivered_before_order_creation_is_replayed(
    org: Org, pair: Pair, unheard: bool
) -> None:
    if unheard:
        await org.call(
            "POST", f"/findings/{pair.finding}/not-solved", {"note": "No answer"}
        )
    await switch_work_orders(org, enabled=False)
    await org.call("POST", f"/findings/{pair.finding}/solve", {"note": "Dry"})
    await pair.drain(SOLVED)
    await switch_work_orders(org, enabled=True)
    await pair.drain(OPEN, NEWS, SOLVED)
    order = await pair.order()
    assert order["status"] == "open"
    assert _steps(order).count("finding_solved") == 1


async def test_older_news_of_a_finding_changes_nothing(org: Org, pair: Pair) -> None:
    await pair.drain()
    await pair.change(severity="high")
    older = await org.db.scalar(
        select(outbox.Outbox).where(
            outbox.Outbox.topic == CHANGED, outbox.Outbox.organisation_id == org.id
        )
    )
    assert older is not None
    older.next_attempt_at = utc_now() + timedelta(hours=1)
    await org.db.commit()
    await pair.change(severity="critical")
    await pair.drain()
    assert (await pair.order())["priority"] == "urgent"
    await outbox.drain(
        org.db, only_topics=[CHANGED], now=utc_now() + timedelta(hours=2)
    )
    order = await pair.order()
    assert (order["priority"], _steps(order).count("finding_changed")) == ("urgent", 1)


async def test_done_work_can_still_be_checked_after_a_change(
    org: Org, pair: Pair
) -> None:
    await pair.drain()
    await pair.press("", assigned_to=str(org.owner.id))
    await pair.press("/start")
    done = await pair.press("/complete")
    await pair.drain()
    await pair.change(severity="high")
    await pair.drain()
    order = await pair.order()
    assert (order["priority"], order["version"]) == ("high", done["version"])
    # Not repaired: the same order goes back to work, at the level of today.
    await org.call(
        "POST", f"/findings/{pair.finding}/not-solved", {"note": "Still wet"}
    )
    await pair.change(severity="critical")
    await org.call("POST", f"/findings/{pair.finding}/work-order")
    await pair.drain()
    order = await pair.order()
    assert (order["status"], order["priority"]) == ("in_progress", "urgent")


@pytest.mark.parametrize(
    ("announced", "again", "may_solve"),
    [
        ("kept", None, True),
        ("none", None, True),
        ("none", "/resume", False),
        ("none", "/complete", False),
        ("earlier", None, True),
        ("earlier", "/resume", False),
    ],
)
async def test_an_edit_of_done_work_does_not_hold_the_check(
    org: Org, pair: Pair, announced: str, again: str | None, may_solve: bool
) -> None:
    """``none``: the order is from before the column. ``earlier``: an image from before
    it completed the work and told the finding, without setting it."""
    await grant(org.db, org.id, org.viewer, "inspections-supervisor")
    await pair.drain()
    await pair.press("", assigned_to=str(org.owner.id))
    await pair.press("/start")
    done = await pair.press("/complete")
    await pair.drain()
    if announced != "earlier":
        await pair.press("/details", title="Drain cover")
    if again:
        await pair.press("/resume", reason="Still wet")
    if again == "/complete":
        await pair.press("/complete")
    if announced != "kept":
        value = None if announced == "none" else done["version"] - 1
        await org.db.execute(
            update(WorkOrder)
            .where(WorkOrder.id == done["id"])
            .values(announced_version=value)
        )
        await org.db.commit()
    await org.call(
        "POST",
        f"/findings/{pair.finding}/solve",
        {"note": "Dry"},
        by=org.viewer,
        status=200 if may_solve else 409,
    )


@pytest.mark.parametrize("reopened_finding", [False, True])
@pytest.mark.parametrize("cancelled", [False, True])
async def test_a_second_repairer_cannot_solve_before_their_news(
    org: Org, pair: Pair, reopened_finding: bool, cancelled: bool
) -> None:
    await grant(org.db, org.id, org.plain, "inspections-supervisor")
    await grant(org.db, org.id, org.plain, "workorders-officer")
    await grant(org.db, org.id, org.viewer, "inspections-supervisor")
    await pair.drain()
    await pair.press("", team="Electrical")
    await pair.press("/start")
    await pair.press("/complete")
    await pair.drain()
    path = f"/findings/{pair.finding}"
    if reopened_finding:
        await org.call("POST", f"{path}/not-solved", {"note": "Still wet"})
    shown = await org.call("GET", path)
    assert shown["work_order_repaired_by"] == str(org.owner.id)
    sent_back = await pair.press("/resume", reason="Still wet")
    finished = await pair._ask(
        "POST",
        f"/{sent_back['id']}/complete",
        {"version": sent_back["version"]},
        by=org.plain,
    )

    note = {"note": "Dry", "state_key": shown["state_key"]}
    refused = await org.call("POST", f"{path}/solve", note, by=org.plain, status=409)
    assert "latest news of its work order" in refused["detail"]
    if cancelled:
        await pair.press("/resume", reason="Recheck the drain")
        finished = await pair.press("/cancel", reason="No further work needed")
    earlier = await org.db.scalars(
        select(outbox.Outbox).where(
            outbox.Outbox.organisation_id == org.id,
            outbox.Outbox.topic == NEWS,
            outbox.Outbox.status == "pending",
            outbox.Outbox.payload["data"]["version"].as_integer() < finished["version"],
        )
    )
    for message in earlier:
        message.next_attempt_at = utc_now() + timedelta(hours=1)
    await org.db.commit()
    await pair.drain(NEWS)
    checked = {"note": "Dry"}
    refused = await org.call("POST", f"{path}/solve", checked, by=org.plain, status=403)
    assert refused["code"] == "repaired_by_you"
    solved = await org.call("POST", f"{path}/solve", checked, by=org.viewer)
    assert solved["status"] == "solved"


async def test_the_photos_of_a_persons_work_stay_where_they_are(org: Org) -> None:
    template = await org.template()
    inspection = await org.start(
        template,
        subject={"kind": "person_work", "reference": "S-1", "name": "J. X"},
        location="Terminal",
    )
    photos = [await org.photo()]
    await org.answer(
        inspection,
        CRITERIA[0]["key"],
        result="fail",
        photo_ids=photos,
        location="Room 4",
        latitude=12.0,
        longitude=-61.7,
    )
    await org.answer(inspection, "depth", number=1)
    finding = (await org.finish(inspection))["findings"][0]["id"]
    await org.call("POST", f"/findings/{finding}/work-order")
    pair = Pair(org, finding)
    await pair.drain()
    await pair.change(severity="high", photo_ids=[await _photo(org)])
    await pair.drain()
    order = await pair.order()
    assert (order["priority"], order["lines"]) == ("high", [])
    # Neither the place written with the fault nor that of the round.
    assert (order["place"], order["latitude"]) == ("Not given", None)


async def test_the_order_does_not_say_who_raised_the_level_of_a_persons_fault(
    org: Org,
) -> None:
    inspection = await org.start(
        await org.template(),
        subject={"kind": "person_work", "reference": "S-1", "name": "J. X"},
    )
    await grant(org.db, org.id, org.plain, "inspections-inspector")
    said = {
        "client_key": "helper-1",
        "criterion_key": CRITERIA[0]["key"],
        "client_time": utc_now().isoformat() + "Z",
        "result": "fail",
        "raise_now": True,
    }
    path = f"/inspections/{inspection}/answers"
    await org.call("POST", path, said, by=org.plain)
    (finding,) = (await org.call("GET", "/findings"))["data"]
    await org.call("POST", f"/findings/{finding['id']}/work-order")
    pair = Pair(org, finding["id"])
    await pair.drain()
    worse = {"client_key": "helper-2", "seen_key": "helper-1", "severity": "critical"}
    await org.call("POST", path, {**said, **worse}, by=org.plain)
    await pair.drain()
    order = await pair.order()
    last = order["history"][-1]
    assert (order["priority"], last["what"]) == ("urgent", "finding_changed")
    assert last["by"] is None
    assert str(org.plain.id) not in str(order)


async def _told(org: Org) -> list[uuid.UUID]:
    rows = await org.db.scalars(
        select(Notification.recipient_user_id).where(
            Notification.organisation_id == org.id,
            Notification.event_key == "workorders.finding_accepted",
        )
    )
    return list(rows)


async def _accept(org: Org, pair: Pair) -> None:
    # The inspector raised it, so the owner may accept it.
    await org.call(
        "POST", f"/findings/{pair.finding}/accept", {"reason": "No aircraft uses it"}
    )


async def test_who_has_the_order_hears_that_the_finding_was_accepted(
    org: Org, pair: Pair
) -> None:
    await pair.drain()
    await pair.press("", assigned_to=str(org.plain.id))
    await pair.drain()
    await _accept(org, pair)
    await pair.drain()
    order = await pair.order()
    last = order["history"][-1]
    assert (order["status"], order["version"]) == ("assigned", 2)
    assert (last["what"], last["by"]) == ("finding_accepted", str(org.owner.id))
    # The reason stays with the finding.
    assert last["reason"] is None
    assert await _told(org) == [org.plain.id]


async def test_an_accepted_finding_reaches_an_order_nobody_has(
    org: Org, pair: Pair
) -> None:
    await grant(org.db, org.id, org.viewer, "workorders-manager")
    await grant(org.db, org.id, org.plain, "workorders-officer")
    await _accept(org, pair)
    # Heard before there is an order, and again with the first news of it.
    await pair.drain(ACCEPTED)
    await pair.drain(OPEN)
    await pair.drain(NEWS)
    await pair.drain(ACCEPTED)
    order = await pair.order()
    assert _steps(order) == ["opened", "finding_accepted"]
    assert await _told(org) == [org.viewer.id]


async def test_who_gets_accepted_work_back_is_told(org: Org, pair: Pair) -> None:
    await pair.drain()
    await grant(org.db, org.id, org.plain, "workorders-officer")
    order = await pair.press("", assigned_to=str(org.plain.id))
    for step in ("start", "complete"):
        version = {"version": order["version"]}
        path = f"/{order['id']}/{step}"
        order = await pair._ask("POST", path, version, by=org.plain)
    await pair.drain()
    await _accept(org, pair)
    await pair.drain()
    # Nothing is left to do on done work, so nobody is told.
    assert await _told(org) == []
    await pair.press("/resume", reason="Not dry yet")
    await pair.drain()
    assert await _told(org) == [org.plain.id]
    assert _steps(await pair.order()).count("finding_accepted") == 2


async def test_one_acceptance_is_noted_once(org: Org, pair: Pair) -> None:
    await pair.drain(OPEN)
    # The order is there, but its news has not been heard: both are published.
    await _accept(org, pair)
    await pair.drain(ACCEPTED)
    await pair.drain()
    assert _steps(await pair.order()) == ["opened", "finding_accepted"]


def _holder(finding: dict[str, Any]) -> tuple[Any, ...]:
    return tuple(
        finding[f"work_order_{field}"]
        for field in ("taken", "assigned_to", "assigned_to_name", "team")
    )


async def test_a_finding_shows_who_has_its_order(org: Org, pair: Pair) -> None:
    nobody = (False, None, None, None)
    path = f"/findings/{pair.finding}"

    async def holder(by: User | None = None) -> tuple[Any, ...]:
        await pair.drain()
        (listed,) = (await org.call("GET", "/findings", by=by))["data"]
        read = await org.call("GET", path, by=by)
        inspection = await org.call(
            "GET", f"/inspections/{read['inspection_id']}", by=by
        )
        (within,) = inspection["findings"]
        assert _holder(listed) == _holder(read) == _holder(within)
        return _holder(read)

    assert await holder() == nobody
    await pair.press("", assigned_to=str(org.inspector.id))
    name = name_of(org.inspector)
    assert await holder() == (True, str(org.inspector.id), name, None)
    # The answer to a change says only that somebody has it.
    changed = await org.call("PATCH", path, {"title": "Lamp"})
    assert _holder(changed) == (True, None, None, None)
    # Given to another before it is done: the status stays, the finding hears of it.
    await pair.press("", team="Electrical")
    assert await holder() == (True, None, None, "Electrical")
    # Somebody who may not read work orders sees that it is taken, not by whom.
    assert await holder(org.viewer) == (True, None, None, None)
    await grant(org.db, org.id, org.viewer, "workorders-officer")
    assert await holder(org.viewer) == (True, None, None, "Electrical")

    await pair.press("/start")
    await pair.press("/complete")
    assert await holder() == (True, None, None, "Electrical")
    await org.call("POST", f"{path}/not-solved", {"note": "Still dark"})
    assert await holder() == nobody


async def test_a_cancelled_order_is_with_nobody(org: Org, pair: Pair) -> None:
    await pair.drain()
    await pair.press("", assigned_to=str(org.inspector.id))
    await pair.press("/cancel", reason="Replaced next week")
    await pair.drain()
    read = await org.call("GET", f"/findings/{pair.finding}")
    assert read["work_order_status"] == "cancelled"
    assert _holder(read) == (False, None, None, None)


@pytest.mark.parametrize("handed_on", [False, True])
async def test_who_worked_on_a_cancelled_order_does_not_check_the_finding(
    org: Org, pair: Pair, handed_on: bool
) -> None:
    await grant(org.db, org.id, org.plain, "workorders-officer")
    await grant(org.db, org.id, org.plain, "inspections-supervisor")
    await grant(org.db, org.id, org.viewer, "inspections-supervisor")
    path = f"/findings/{pair.finding}"
    await pair.drain()
    order = await pair.order()
    order = await pair._ask(
        "POST", f"/{order['id']}/take", {"version": order["version"]}, by=org.plain
    )
    if handed_on:
        await pair._ask(
            "POST", f"/{order['id']}/start", {"version": order["version"]}, by=org.plain
        )
        await pair.press("", assigned_to=str(org.inspector.id))
    await pair.press("/cancel", reason="Not needed")
    await pair.drain()

    assert (await org.call("GET", path, by=org.plain))["can_solve"] is False
    assert (await org.call("GET", path, by=org.viewer))["can_solve"] is True
    checked = {"note": "Dry"}
    refused = await org.call("POST", f"{path}/solve", checked, by=org.plain, status=403)
    assert refused["code"] == "repaired_by_you"

    # Later work by somebody else, finished: that person is the repairer.
    await org.call("POST", f"{path}/work-order")
    await pair.drain()
    listed = await pair._ask("GET", "?status=open")
    (new,) = listed["data"]
    body = {"assigned_to": str(org.owner.id), "version": new["version"]}
    new = await pair._ask("PATCH", f"/{new['id']}", body)
    for step in ("start", "complete"):
        new = await pair._ask(
            "POST", f"/{new['id']}/{step}", {"version": new["version"]}
        )
    await pair.drain()
    await org.call("POST", f"{path}/solve", checked, status=403)
    await org.call("POST", f"{path}/solve", checked, by=org.plain)


async def test_a_reopened_order_that_is_cancelled_still_bars_who_worked_on_it(
    org: Org, pair: Pair
) -> None:
    """It was made before the order that somebody finished, but cancelled after it."""
    await grant(org.db, org.id, org.plain, "workorders-officer")
    await grant(org.db, org.id, org.plain, "inspections-supervisor")
    await grant(org.db, org.id, org.viewer, "inspections-supervisor")
    path = f"/findings/{pair.finding}"

    async def step(order: dict[str, Any], name: str, **body: Any) -> dict[str, Any]:
        by = body.pop("by", None)
        return await pair._ask(
            "POST", f"/{order['id']}/{name}", {"version": order["version"], **body}, by
        )

    async def finished() -> dict[str, Any]:
        await pair.drain()
        (order,) = (await pair._ask("GET", "?status=open"))["data"]
        order = await pair._ask(
            "PATCH",
            f"/{order['id']}",
            {"assigned_to": str(org.owner.id), "version": order["version"]},
        )
        order = await step(await step(order, "start"), "complete")
        await org.db.execute(
            update(WorkOrder)
            .where(WorkOrder.id == order["id"])
            .values(completed_by=org.inspector.id)
        )
        await org.db.commit()
        order = await step(order, "close")
        await pair.drain()
        await org.call("POST", f"{path}/not-solved", {"note": "Still wet"})
        return order

    first = await finished()
    await org.call("POST", f"{path}/work-order")
    await finished()
    first = await step(first, "reopen")
    first = await step(first, "take", by=org.plain)
    first = await step(first, "start", by=org.plain)
    await step(first, "cancel", reason="Not needed")
    await pair.drain()

    assert (await org.call("GET", path, by=org.plain))["can_solve"] is False
    (listed,) = (await org.call("GET", "/findings", by=org.plain))["data"]
    assert listed["can_solve"] is False
    note = {"note": "Dry"}
    refused = await org.call("POST", f"{path}/solve", note, by=org.plain, status=403)
    assert refused["code"] == "repaired_by_you"
    await switch_work_orders(org, False)
    await org.call("POST", f"{path}/solve", note, by=org.plain, status=403)
    await org.call("POST", f"{path}/solve", note, by=org.viewer)


async def _checkers(org: Org) -> None:
    """``plain`` works and checks; ``viewer`` only checks."""
    await grant(org.db, org.id, org.plain, "workorders-officer")
    await grant(org.db, org.id, org.plain, "inspections-supervisor")
    await grant(org.db, org.id, org.viewer, "inspections-supervisor")


async def _step(
    pair: Pair, order: dict[str, Any], name: str, by: User | None = None, **body: Any
) -> dict[str, Any]:
    body = {"version": order["version"], **body}
    return await pair._ask("POST", f"/{order['id']}/{name}", body, by)


async def _done(pair: Pair, by: User | None = None) -> dict[str, Any]:
    """The open order of the finding, finished by the owner or somebody else."""
    await pair.drain()
    (order,) = (await pair._ask("GET", "?status=open"))["data"]
    for name in ("take", "start", "complete"):
        order = await _step(pair, order, name, by)
    await pair.drain()
    return order


async def test_who_finished_an_older_order_last_does_not_check_the_finding(
    org: Org, pair: Pair
) -> None:
    await _checkers(org)
    path, note = f"/findings/{pair.finding}", {"note": "Dry"}
    await grant(org.db, org.id, org.inspector, "workorders-manager")
    old = await _step(pair, await _done(pair), "close", org.inspector)
    await pair.drain()
    await org.call("POST", f"{path}/not-solved", {"note": "Still wet"})
    await org.call("POST", f"{path}/work-order")
    await _step(pair, await _done(pair), "close", org.inspector)
    await pair.drain()
    assert (await org.call("GET", path, by=org.plain))["can_solve"] is True

    old = await _step(pair, old, "reopen")
    old = await _step(pair, old, "take", org.plain)
    old = await _step(pair, old, "start", org.plain)
    old = await _step(pair, old, "complete", org.plain)
    await pair.drain()
    refused = await org.call("POST", f"{path}/solve", note, by=org.viewer, status=409)
    assert "not closed yet" in refused["detail"]
    await _step(pair, old, "close")
    await pair.drain()

    assert (await org.call("GET", path, by=org.plain))["can_solve"] is False
    refused = await org.call("POST", f"{path}/solve", note, by=org.plain, status=403)
    assert refused["code"] == "repaired_by_you"
    await org.call("POST", f"{path}/solve", note, by=org.viewer)


@pytest.mark.parametrize("closed", [False, True])
async def test_work_that_came_back_frees_nobody(
    org: Org, pair: Pair, closed: bool
) -> None:
    await _checkers(org)
    await grant(org.db, org.id, org.inspector, "workorders-manager")
    path, note = f"/findings/{pair.finding}", {"note": "Dry"}
    await pair.drain()
    order = await _step(pair, await pair.order(), "take", org.plain)
    await _step(pair, order, "cancel", reason="Not needed")
    await pair.drain()
    await org.call("POST", f"{path}/work-order")
    order = await _done(pair)
    assert (await org.call("GET", path, by=org.plain))["can_solve"] is True
    if closed:
        order = await _step(pair, order, "close", org.inspector)
        order = await _step(pair, order, "reopen")
    else:
        order = await _step(pair, order, "resume", reason="Still wet")
    await _step(pair, order, "cancel", reason="Not needed")
    await pair.drain()

    assert (await org.call("GET", path, by=org.plain))["can_solve"] is False
    await org.call("POST", f"{path}/solve", note, by=org.plain, status=403)
    await org.call("POST", f"{path}/solve", note, status=403)
    await org.call("POST", f"{path}/solve", note, by=org.viewer)


@pytest.mark.parametrize("what", ["time", "tick", "comment"])
async def test_work_written_on_a_cancelled_order_counts(
    org: Org, pair: Pair, what: str
) -> None:
    await _checkers(org)
    await pair.drain()
    await pair.press("", assigned_to=str(org.inspector.id))
    await pair.press("/details", checks=[{"label": "Drain open"}])
    order = await pair.press("/start")
    (check,) = order["checks"]
    if what == "time":
        await pair._ask("POST", f"/{order['id']}/lines", {"minutes": 20}, by=org.plain)
    elif what == "comment":
        await pair._ask(
            "POST", f"/{order['id']}/comments", {"text": "Hurry"}, by=org.plain
        )
    else:
        tick = {"done": True, "opening": order["opening"]}
        await pair._ask(
            "PATCH", f"/{order['id']}/checks/{check['id']}", tick, by=org.plain
        )
    await pair.press("/cancel", reason="Not needed")
    await pair.drain()
    read = await org.call("GET", f"/findings/{pair.finding}", by=org.plain)
    assert read["can_solve"] is (what == "comment")


async def test_a_deleted_account_gives_its_order_up(org: Org, pair: Pair) -> None:
    await pair.drain()
    await pair.press("", assigned_to=str(org.inspector.id))
    # The news of the assignment is still on its way when the account goes.
    deletion = AccountDeletion(org.inspector.id, utc_now(), (org.id,))
    await on_account_deleted(org.db, deletion)
    await org.db.commit()
    await pair.drain()
    read = await org.call("GET", f"/findings/{pair.finding}")
    assert _holder(read) == (False, None, None, None)
    assert (await pair.order())["assigned_to"] is None


async def test_delayed_closing_news_cannot_restore_a_deleted_assignee(
    org: Org, pair: Pair, monkeypatch: pytest.MonkeyPatch
) -> None:
    await pair.drain()
    await pair.press("", assigned_to=str(org.inspector.id))
    await pair.drain()
    await pair.press("/start")
    await pair.press("/complete")
    closer = await make_user(org.db)
    await add_member(
        org.db, organisation_id=org.id, user_id=closer.id, role=MembershipRole.ADMIN
    )
    await org.db.commit()
    order = await pair.order()
    await pair._ask(
        "POST", f"/{order['id']}/close", {"version": order["version"]}, by=closer
    )
    at_commit, proceed = asyncio.Event(), asyncio.Event()
    async with async_session_factory() as other:
        assignee = await other.get_one(User, org.inspector.id)
        commit = other.commit

        async def hold_deletion() -> None:
            at_commit.set()
            await proceed.wait()
            await commit()

        monkeypatch.setattr(other, "commit", hold_deletion)
        deletion = asyncio.create_task(
            auth_service.delete_user(session=other, user=assignee)
        )
        delivery = None
        try:
            await asyncio.wait_for(at_commit.wait(), 20)
            delivery = asyncio.create_task(pair.drain(NEWS))
            await wait_until_blocked()
        finally:
            proceed.set()
            await asyncio.wait_for(deletion, 20)
            if delivery is not None:
                await asyncio.wait_for(delivery, 20)
    read = await org.call("GET", f"/findings/{pair.finding}")
    assert read["work_order_status"] == "closed"
    assert _holder(read) == (False, None, None, None)
    assert (await pair.order())["assigned_to"] == str(org.inspector.id)


async def test_a_new_photo_or_level_from_the_round_reaches_the_order(org: Org) -> None:
    inspection = await org.start(await org.template())
    fail = {"result": "fail", "raise_now": True}
    photos = [await org.photo()]
    await org.answer(inspection, "surface", key="one", **fail, photo_ids=photos)
    (finding,) = (await org.call("GET", "/findings"))["data"]
    await org.call("POST", f"/findings/{finding['id']}/work-order")
    pair = Pair(org, finding["id"])
    await pair.drain()
    order = await pair.order()
    assert (order["priority"], len(order["lines"])) == ("normal", 1)
    more = {"seen_key": "one", "severity": "critical", "photo_ids": [await org.photo()]}
    await org.answer(inspection, "surface", **fail, **more)
    await pair.drain()
    order = await pair.order()
    assert (order["priority"], len(order["lines"])) == ("urgent", 2)
    last = order["history"][-1]
    assert (last["what"], last["by"]) == ("finding_changed", str(org.inspector.id))
    # The signature adds nothing that the order has not heard.
    await org.answer(inspection, "depth", number=1)
    await org.finish(inspection)
    await pair.drain()
    assert (await pair.order())["version"] == order["version"]


async def test_the_first_news_for_an_older_order_keeps_what_a_person_chose(
    org: Org, pair: Pair
) -> None:
    await pair.drain()
    own = (utc_now() + timedelta(days=40)).replace(microsecond=0).isoformat() + "Z"
    await pair.press("/details", due_at=own, priority="low")
    await org.db.execute(
        update(WorkOrder)
        .where(WorkOrder.organisation_id == org.id)
        .values(source_change=None, source_priority=None, source_solve_before=None)
    )
    await org.db.commit()
    await pair.change(severity="high")
    await pair.drain()
    order = await pair.order()
    assert (order["priority"], order["due_at"]) == ("low", own)
    assert _steps(order)[-1] == "finding_changed"
    # From then on its finding is known, so the next change is followed.
    await pair.change(severity="critical")
    await pair.drain()
    order = await pair.order()
    assert (order["priority"], order["due_at"]) == ("urgent", own)


async def test_somebody_who_left_is_not_told_of_an_accepted_finding(
    org: Org, pair: Pair
) -> None:
    await grant(org.db, org.id, org.viewer, "workorders-manager")
    await pair.drain()
    await pair.press("", assigned_to=str(org.plain.id))
    await org.db.execute(
        update(Membership)
        .where(Membership.organisation_id == org.id, Membership.user_id == org.plain.id)
        .values(status=MembershipStatus.REMOVED.value)
    )
    await org.db.commit()
    await _accept(org, pair)
    await pair.drain()
    assert await _told(org) == [org.viewer.id]


async def test_who_has_the_order_cannot_solve_it_while_work_orders_is_off(
    org: Org, pair: Pair
) -> None:
    note, path = {"note": "Swept"}, f"/findings/{pair.finding}"
    await grant(org.db, org.id, org.plain, "inspections-supervisor")
    await pair.drain()
    await pair.press("", assigned_to=str(org.plain.id))
    await pair.drain()
    await switch_work_orders(org, enabled=False)
    refused = await org.call("POST", f"{path}/solve", note, by=org.plain, status=403)
    assert refused["code"] == "repaired_by_you"
    solved = await org.call("POST", f"{path}/solve", note)
    assert (solved["repairer_unknown"], solved["closed_by_repairer"]) == (True, False)
    # Dropping the order left over does not tell who did the work.
    await switch_work_orders(org, enabled=True)
    await pair.press("/cancel", reason="Not needed")
    await pair.drain()
    found = await org.call("GET", path)
    assert (found["status"], found["repairer_unknown"]) == ("solved", True)


@pytest.mark.parametrize("same", [True, False])
async def test_later_news_says_who_did_the_repair(
    org: Org, pair: Pair, same: bool
) -> None:
    await grant(org.db, org.id, org.plain, "inspections-supervisor")
    await grant(org.db, org.id, org.plain, "workorders-officer")
    await pair.drain()
    await pair.press("", team="Electrical")
    await pair.drain()
    await switch_work_orders(org, enabled=False)
    path = f"/findings/{pair.finding}"
    checker = org.owner if same else org.plain
    solved = await org.call("POST", f"{path}/solve", {"note": "Swept"}, by=checker)
    assert solved["repairer_unknown"]
    await switch_work_orders(org, enabled=True)
    await pair.press("/start")
    await pair.press("/complete")
    await pair.drain()
    found = await org.call("GET", path)
    assert (found["repairer_unknown"], found["closed_by_repairer"]) == (False, same)
