"""The action list (#1873): open items of the log with an owner and a last day."""

import uuid
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import User
from src.opslog import actions
from src.opslog.models import OpsLogEntry
from src.organisations import grants
from src.organisations.models import Membership, MembershipRole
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

    await _grant(db_async, world.org_id, world.plain, "opslog-supervisor")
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
