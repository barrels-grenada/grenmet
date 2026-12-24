"""The action list (#1873): open items of the log with an owner and a last day."""

import uuid
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import service as auth_service
from src.auth.models import User
from src.opslog import actions
from src.opslog.models import OpsLogEntry
from src.organisations import grants
from src.organisations.models import Membership, MembershipRole, MembershipStatus
from src.utils.timezones import local_today
from tests.factories import make_user
from tests.opslog.test_opslog_handover import _follow_up, _hand_over, _read
from tests.opslog.test_opslog_routes import API, World, _entry, _grant, _log, _world
from tests.organisations.support import make_org

pytestmark = pytest.mark.asyncio


def _day(offset: int) -> str:
    return (local_today() + timedelta(days=offset)).isoformat()


async def _action(
    client: httpx.AsyncClient, world: World, log_id: object, text: str, **body: object
) -> dict[str, Any]:
    made = await client.post(
        f"{API}/logs/{log_id}/actions",
        headers=world.h(world.owner),
        json={"text": text, **body},
    )
    assert made.status_code == 201, made.text
    action: dict[str, Any] = made.json()
    return action


async def _list(
    client: httpx.AsyncClient, world: World, user: User, **params: str
) -> dict[str, Any]:
    response = await client.get(
        f"{API}/actions", headers=world.h(user), params=dict(params)
    )
    assert response.status_code == 200, response.text
    page: dict[str, Any] = response.json()
    return page


def _texts(page: dict[str, Any]) -> list[str]:
    return [row["text"] for row in page["data"]]


async def test_late_actions_come_first_then_the_next_due(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    await _action(async_client, world, log_id, "No last day")
    await _action(async_client, world, log_id, "Next week", due_on=_day(7))
    late = await _action(
        async_client,
        world,
        log_id,
        "Renew the stand 3 light",
        due_on=_day(-1),
        owner_id=str(world.writer.id),
        team="Electrical",
    )
    await _action(async_client, world, log_id, "Today", due_on=_day(0))

    page = await _list(async_client, world, world.writer)
    assert _texts(page) == [
        "Renew the stand 3 light",
        "Today",
        "Next week",
        "No last day",
    ]
    assert (page["count"], page["unfinished"], page["late"]) == (4, 4, 1)
    assert late["late"] is True
    assert late["owner_name"]
    assert late["team"] == "Electrical"
    assert late["state"] == "open"

    mine = await _list(async_client, world, world.writer, mine="true")
    assert _texts(mine) == ["Renew the stand 3 light"]


async def test_start_done_open_again_and_drop(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    action = await _action(async_client, world, log_id, "Repair the fence")
    url = f"{API}/actions/{action['id']}"

    started = await async_client.post(f"{url}/start", headers=world.h(world.writer))
    assert started.json()["state"] == "in_progress"
    again = await async_client.post(f"{url}/start", headers=world.h(world.writer))
    assert again.json()["started_at"] == started.json()["started_at"]

    done = await _follow_up(async_client, world, str(action["id"]), world.writer, False)
    assert done.status_code == 200, done.text
    finished = await _list(async_client, world, world.writer, show="finished")
    assert [row["state"] for row in finished["data"]] == ["done"]
    refused = await async_client.post(f"{url}/start", headers=world.h(world.writer))
    assert refused.status_code == 409

    await _follow_up(async_client, world, str(action["id"]), world.writer, True)
    page = await _list(async_client, world, world.writer)
    assert [row["state"] for row in page["data"]] == ["open"]

    no_reason = await async_client.post(
        f"{url}/drop", headers=world.h(world.owner), json={"reason": "  "}
    )
    assert no_reason.status_code == 422
    dropped = await async_client.post(
        f"{url}/drop",
        headers=world.h(world.owner),
        json={"reason": "The fence is replaced next month"},
    )
    assert dropped.json()["state"] == "dropped"
    assert dropped.json()["dropped_reason"] == "The fence is replaced next month"
    assert dropped.json()["closed_by_name"]


async def test_a_start_is_of_the_action_as_it_was_read(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    action = await _action(async_client, world, log_id, "Repair the fence")
    url = f"{API}/actions/{action['id']}"
    headers = world.h(world.writer)
    seen = {"expected_updated_at": action["updated_at"]}

    given = await async_client.patch(
        url, headers=world.h(world.owner), json={"team": "Grounds"}
    )
    stale = await async_client.post(f"{url}/start", headers=headers, json=seen)
    assert stale.status_code == 409
    [row] = (await _list(async_client, world, world.writer))["data"]
    assert row["state"] == "open"

    seen = {"expected_updated_at": given.json()["updated_at"]}
    started = await async_client.post(f"{url}/start", headers=headers, json=seen)
    assert started.json()["state"] == "in_progress"
    # The answer was lost and the phone sends it again.
    again = await async_client.post(f"{url}/start", headers=headers, json=seen)
    assert again.json() == started.json()

    # Closed and opened again: the old start does not start it a second time.
    entry_id = str(action["id"])
    await _follow_up(async_client, world, entry_id, world.writer, False)
    await _follow_up(async_client, world, entry_id, world.writer, True)
    late = await async_client.post(f"{url}/start", headers=headers, json=seen)
    assert late.status_code == 409


async def test_an_action_stands_in_the_next_handover_until_it_is_closed(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    action = await _action(
        async_client,
        world,
        log_id,
        "Clean the drain at stand 1",
        owner_id=str(world.writer.id),
        team="Grounds",
        due_on=_day(-2),
    )
    made = await _hand_over(async_client, world, log_id, started_ago=8)
    assert made.status_code == 201, made.text
    [item] = made.json()["open_items"]
    assert item["entry_id"] == action["id"]
    assert (item["team"], item["due_on"], item["late"]) == ("Grounds", _day(-2), True)
    assert item["owner_name"]

    await async_client.post(
        f"{API}/actions/{action['id']}/drop",
        headers=world.h(world.owner),
        json={"reason": "Done by the contractor"},
    )
    following = await _hand_over(async_client, world, log_id, started_ago=4)
    body: dict[str, Any] = await _read(
        async_client, world, following.json()["id"], world.writer
    )
    assert body["open_items"] == []
    [closed] = body["closed_items"]
    assert closed["dropped_reason"] == "Done by the contractor"


async def test_an_entry_becomes_an_action_when_someone_is_named(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    entry = (await _entry(async_client, world, log_id, world.writer)).json()
    started = await async_client.post(
        f"{API}/actions/{entry['id']}/start", headers=world.h(world.writer)
    )
    assert started.status_code == 409

    url = f"{API}/actions/{entry['id']}"
    given = await async_client.patch(
        url,
        headers=world.h(world.owner),
        json={"owner_id": str(world.writer.id), "due_on": _day(3)},
    )
    assert given.status_code == 200, given.text
    assert given.json()["state"] == "open"
    cleared = await async_client.patch(
        url, headers=world.h(world.owner), json={"owner_id": None}
    )
    assert cleared.json()["owner_id"] is None
    assert cleared.json()["due_on"] == _day(3)


async def test_only_a_member_who_reads_the_log_can_be_named(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    stranger = await make_user(db_async)
    for person in (world.plain, stranger):
        refused = await async_client.post(
            f"{API}/logs/{log_id}/actions",
            headers=world.h(world.owner),
            json={"text": "Check the lights", "owner_id": str(person.id)},
        )
        assert refused.status_code == 422, refused.text

    people = await async_client.get(f"{API}/people", headers=world.h(world.owner))
    listed = people.json()["data"]
    assert {row["id"] for row in listed} == {
        str(world.owner.id),
        str(world.writer.id),
    }
    # No address, and whether a private action can be given to them.
    assert {(row["id"], row["sees_private"]) for row in listed} == {
        (str(world.owner.id), True),
        (str(world.writer.id), False),
    }
    assert set(listed[0]) == {"id", "name", "sees_private"}
    assert people.json()["left_out"] == 0


async def test_the_list_of_people_says_when_it_is_cut(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(actions, "MAX_PEOPLE", 1)
    # ``plain`` may not read the log, so they take nobody's place in the list.
    world = await _world(db_async)
    people = await async_client.get(f"{API}/people", headers=world.h(world.owner))
    assert len(people.json()["data"]) == 1
    assert people.json()["left_out"] == 1


async def test_holders_answers_as_effective_keys_does_for_each_member(
    db_async: AsyncSession,
) -> None:
    world = await _world(db_async, apps=("opslog", "incidents"))
    await _grant(db_async, world.org_id, world.plain, "incidents-responder")
    await _grant(db_async, world.org_id, world.plain, "opslog-supervisor")
    wanted = {
        "opslog.entries.read",
        "opslog.entries.private",
        "incidents.incidents.read",
        # Not entitled: held by nobody.
        "aviationmet.warnings.read",
    }
    held = await grants.holders(
        db_async, organisation_id=world.org_id, permission_keys=wanted
    )
    members = await db_async.scalars(
        select(Membership).where(Membership.organisation_id == world.org_id)
    )
    assert held == {
        member.user_id: keys
        for member in members.all()
        if (keys := wanted & await grants.effective_keys(db_async, membership=member))
    }
    assert held[world.plain.id] == wanted - {"aviationmet.warnings.read"}


async def test_an_action_links_the_record_it_comes_from(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    shift = (await _hand_over(async_client, world, log_id)).json()
    action = await _action(
        async_client,
        world,
        log_id,
        "Order a new wind sock",
        source={"kind": "opslog.handover", "id": shift["id"]},
    )
    record = action["record"]
    assert record["available"] is True
    assert record["title"].startswith("Handover ")

    # A record of another organisation, or of no module, is refused alike.
    other = await _world(db_async)
    other_log = (await _log(async_client, other))["id"]
    for source in (
        {"kind": "opslog.handover", "id": shift["id"]},
        {"kind": "unknown.record", "id": "x"},
    ):
        refused = await async_client.post(
            f"{API}/logs/{other_log}/actions",
            headers=other.h(other.owner),
            json={"text": "Take over", "source": source},
        )
        assert refused.status_code == 422, refused.text


async def test_each_step_needs_its_own_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    action = await _action(async_client, world, log_id, "Repaint the marking")
    url = f"{API}/actions/{action['id']}"
    writer = world.h(world.writer)
    answers = [
        await async_client.post(
            f"{API}/logs/{log_id}/actions", headers=writer, json={"text": "x"}
        ),
        await async_client.patch(url, headers=writer, json={"team": "x"}),
        await async_client.post(f"{url}/drop", headers=writer, json={"reason": "x"}),
        await async_client.get(f"{API}/people", headers=writer),
        await async_client.get(f"{API}/actions", headers=world.h(world.plain)),
    ]
    assert [a.status_code for a in answers] == [403] * 5

    await _grant(db_async, world.org_id, world.plain, "opslog-report-writer")
    given = await async_client.patch(
        url, headers=world.h(world.plain), json={"team": "Markings"}
    )
    assert given.status_code == 200, given.text


async def test_private_actions_are_hidden_without_the_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    entry = await _entry(async_client, world, log_id, world.owner, private=True)
    await _follow_up(async_client, world, entry.json()["id"], world.owner, True)

    assert (await _list(async_client, world, world.owner))["count"] == 1
    hidden = await _list(async_client, world, world.writer)
    assert (hidden["count"], hidden["data"]) == (0, [])
    started = await async_client.post(
        f"{API}/actions/{entry.json()['id']}/start", headers=world.h(world.writer)
    )
    assert started.status_code == 404
    # And it is not given to somebody who could not find it.
    url = f"{API}/actions/{entry.json()['id']}"
    refused = await async_client.patch(
        url, headers=world.h(world.owner), json={"owner_id": str(world.writer.id)}
    )
    assert refused.status_code == 422
    assert "private" in refused.text
    given = await async_client.patch(
        url, headers=world.h(world.owner), json={"owner_id": str(world.owner.id)}
    )
    assert given.status_code == 200, given.text


async def test_actions_are_kept_apart_by_airport_and_organisation(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    first = (await _log(async_client, world, airport="TGPY"))["id"]
    second = (await _log(async_client, world, airport="TGPZ"))["id"]
    await _action(async_client, world, first, "At the first airport")
    await _action(async_client, world, second, "At the second airport")
    page = await _list(async_client, world, world.writer, airport="TGPZ")
    assert _texts(page) == ["At the second airport"]
    assert page["unfinished"] == 1

    outsider = await make_user(db_async)
    other = await make_org(
        db_async,
        f"Other {uuid.uuid4().hex[:6]}",
        members=((outsider, MembershipRole.OWNER),),
        apps=("opslog",),
    )
    elsewhere = World(other.id, outsider, outsider, outsider)
    assert (await _list(async_client, elsewhere, outsider))["count"] == 0


async def test_the_team_is_not_written_to_the_history(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    action = await _action(async_client, world, log_id, "Check", team="Team in words")
    rows = (
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.record_id == str(action["id"]))
        )
    ).all()
    assert rows
    assert all("Team in words" not in str(row.changes) for row in rows)


async def test_an_automatic_action_is_at_the_airport_of_its_record(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """The incident is at one airport, the log its entry landed in at another."""
    world = await _world(db_async, apps=("opslog", "incidents"))
    log_id = (await _log(async_client, world, airport="TGPY"))["id"]
    incident = await async_client.post(
        "/api/v1/incidents/org/incidents",
        headers=world.h(world.owner),
        json={"title": "Fuel spill", "airport": "TGPZ"},
    )
    assert incident.status_code == 201, incident.text
    action = await _action(async_client, world, log_id, "Clean the stand")
    await db_async.execute(
        update(OpsLogEntry)
        .where(OpsLogEntry.id == action["id"])
        .values(
            source="automatic",
            source_kind="incidents.incident",
            source_id=incident.json()["id"],
        )
    )
    await db_async.commit()
    page = await _list(async_client, world, world.owner, airport="TGPZ")
    assert _texts(page) == ["Clean the stand"]
    assert (page["data"][0]["airport"], page["unfinished"]) == ("TGPZ", 1)
    other = await _list(async_client, world, world.owner, airport="TGPY")
    assert (_texts(other), other["unfinished"]) == ([], 0)


async def test_a_repeated_or_old_form_does_not_undo_newer_work(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    owner = world.h(world.owner)
    log_id = (await _log(async_client, world))["id"]
    action = await _action(async_client, world, log_id, "Repair the fence")
    url = f"{API}/actions/{action['id']}"
    drop = {"reason": "Not needed", "expected_updated_at": action["updated_at"]}
    dropped = await async_client.post(f"{url}/drop", headers=owner, json=drop)
    assert dropped.status_code == 200, dropped.text
    # A colleague opens it again; the first person's phone repeats the drop.
    entry_url = f"{API}/entries/{action['id']}/follow-up"
    again = await async_client.put(
        entry_url,
        headers=world.h(world.writer),
        json={"open": True, "expected_updated_at": dropped.json()["updated_at"]},
    )
    assert again.status_code == 200, again.text
    current = again.json()["updated_at"]
    repeated = await async_client.post(f"{url}/drop", headers=owner, json=drop)
    assert repeated.status_code == 409
    assert repeated.json()["updated_at"] == current
    # The same for "done", and for a form filled in before.
    old = {"expected_updated_at": action["updated_at"]}
    done = await async_client.put(entry_url, headers=owner, json={"open": False, **old})
    assert done.status_code == 409
    given = await async_client.patch(url, headers=owner, json={"team": "Late", **old})
    assert given.status_code == 409
    [row] = (await _list(async_client, world, world.owner))["data"]
    assert (row["state"], row["team"], row["updated_at"]) == ("open", None, current)

    fresh = await async_client.patch(
        url, headers=owner, json={"team": "Fences", "expected_updated_at": current}
    )
    assert fresh.status_code == 200, fresh.text
    assert fresh.json()["updated_at"] != current
    # Closing twice is no conflict: the second call would change nothing.
    close = {"open": False, "expected_updated_at": fresh.json()["updated_at"]}
    for _ in range(2):
        closed = await async_client.put(entry_url, headers=owner, json=close)
        assert closed.status_code == 200, closed.text
    # Older callers say nothing, and nothing is compared.
    reopened = await async_client.put(entry_url, headers=owner, json={"open": True})
    assert reopened.status_code == 200


async def test_a_repeated_request_makes_one_record(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _grant(db_async, world.org_id, world.plain, "opslog-report-writer")
    log_id = (await _log(async_client, world))["id"]

    async def post(
        path: str, body: dict[str, object], key: str, user: User | None = None
    ) -> httpx.Response:
        headers = {**world.h(user or world.owner), "Idempotency-Key": key}
        return await async_client.post(f"{API}{path}", headers=headers, json=body)

    actions_url = f"/logs/{log_id}/actions"
    body: dict[str, object] = {"text": "Repair the fence"}
    first = await post(actions_url, body, "a")
    again = await post(actions_url, body, "a")
    assert (first.status_code, again.status_code) == (201, 201), again.text
    assert again.json()["id"] == first.json()["id"]
    assert again.headers["Idempotency-Replayed"] == "true"
    assert (await post(actions_url, {"text": "Other"}, "a")).status_code == 409
    # A key of one person never answers another.
    other = await post(actions_url, body, "a", world.plain)
    assert other.json()["id"] != first.json()["id"]
    assert (await _list(async_client, world, world.owner))["count"] == 2

    project = await post("/projects", {"name": "Lights"}, "a")
    assert project.status_code == 409  # The key names another request.
    project = await post("/projects", {"name": "Lights"}, "p")
    repeated = await post("/projects", {"name": "Lights"}, "p")
    assert repeated.json()["id"] == project.json()["id"]

    # An old note that a phone sends again does not cover the newer one.
    notes = f"/projects/{project.json()['id']}/notes"
    note = {"state": "on_track", "next_step": "Order"}
    await post(notes, {**note, "percent": 10}, "n1")
    await post(notes, {**note, "percent": 60}, "n2", world.plain)
    late = await post(notes, {**note, "percent": 10}, "n1")
    assert late.status_code == 201, late.text
    assert late.json()["latest"]["percent"] == 60


async def test_a_note_is_written_over_the_one_that_was_read(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _grant(db_async, world.org_id, world.plain, "opslog-report-writer")
    owner = world.h(world.owner)
    made = await async_client.post(
        f"{API}/projects", headers=owner, json={"name": "Lights"}
    )
    url = f"{API}/projects/{made.json()['id']}/notes"

    async def write(user: User, percent: int, **body: object) -> httpx.Response:
        note = {"state": "on_track", "next_step": "Order", "percent": percent, **body}
        headers = {**world.h(user), "Idempotency-Key": f"note-{percent}"}
        return await async_client.post(url, headers=headers, json=note)

    # Both opened the page while there was no note yet.
    first = await write(world.plain, 10, expected_latest_id=None)
    assert first.status_code == 201, first.text
    late = await write(world.owner, 20, expected_latest_id=None)
    assert late.status_code == 409
    assert "newer note" in late.json()["detail"]
    [listed] = (await async_client.get(f"{API}/projects", headers=owner)).json()["data"]
    assert listed["latest"]["percent"] == 10

    seen = listed["latest"]["id"]
    second = await write(world.owner, 30, expected_latest_id=seen)
    assert second.status_code == 201, second.text
    assert second.json()["latest"]["percent"] == 30
    # Sent again after a lost answer, it is still the same note, not a conflict.
    again = await write(world.owner, 30, expected_latest_id=seen)
    assert (again.status_code, again.json()) == (201, second.json())
    assert (await write(world.plain, 40, expected_latest_id=seen)).status_code == 409
    # Callers that say nothing are not compared.
    assert (await write(world.plain, 50)).status_code == 201


@pytest.mark.parametrize("gone", ["account deleted", "left", "still here"])
async def test_an_action_opened_again_belongs_only_to_a_present_member(
    async_client: httpx.AsyncClient, db_async: AsyncSession, gone: str
) -> None:
    world = await _world(db_async)
    owner_id = str(world.writer.id)
    log_id = (await _log(async_client, world))["id"]
    action = await _action(
        async_client,
        world,
        log_id,
        "Repair the fence",
        owner_id=owner_id,
        team="Grounds",
    )
    entry_id = str(action["id"])
    done = await _follow_up(async_client, world, entry_id, world.owner, False)
    assert done.status_code == 200, done.text
    if gone == "account deleted":
        await auth_service.delete_user(session=db_async, user=world.writer)
    elif gone == "left":
        await db_async.execute(
            update(Membership)
            .where(
                Membership.organisation_id == world.org_id,
                Membership.user_id == world.writer.id,
            )
            .values(status=MembershipStatus.REMOVED.value)
        )
        await db_async.commit()

    again = await _follow_up(async_client, world, entry_id, world.owner, True)
    assert again.status_code == 200, again.text
    [row] = (await _list(async_client, world, world.owner))["data"]
    assert (row["id"], row["state"], row["team"]) == (entry_id, "open", "Grounds")
    present = owner_id if gone == "still here" else None
    assert row["owner_id"] == present
