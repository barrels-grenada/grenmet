"""A role says what, the list of airports says where."""

import asyncio
from typing import Any

import pytest
from sqlalchemy import select

from src.auth.account_deletion import AccountDeletion
from src.auth.models import User
from src.guarding.account_deletion import on_account_deleted
from src.guarding.models import Workplace
from src.utils.datetime import utc_now

from .support import ALONE, HERE, REPORT, THERE, World

pytestmark = pytest.mark.asyncio

BOTH = [HERE, THERE]


async def put(
    w: World, user: User, airports: list[str], shown: list[str], code: int = 200
) -> dict[str, Any]:
    return await w.call(
        f"/setup/staff/{user.id}",
        {"airports": airports, "shown": shown},
        by=w.manager,
        method="PUT",
        code=code,
    )


@pytest.fixture
async def split(w: World) -> World:
    """Two people here, two people there, one manager over both."""
    for person in (w.officer, w.supervisor):
        await put(w, person, [HERE], BOTH)
    for person in (w.other, w.second):
        await put(w, person, [THERE], BOTH)
    return w


async def test_every_record_of_another_airport_is_out_of_reach(split: World) -> None:
    w = split
    post, patrol = await w.post(), await w.patrol()
    await w.post("Post Z", THERE)
    duty = await w.take(post, w.officer)
    walk = await w.call("/rounds", {"patrol_id": patrol}, by=w.officer, code=201)
    shift = await w.call("/shifts/start", {"airport": HERE}, by=w.supervisor, code=201)
    report = await w.call("/reports", REPORT, by=w.officer, code=201)
    place = {"post_id": post, "officer_id": str(w.second.id)}
    start = {"airport": HERE}
    note = {"text": "Seen"}
    end = {"outcome": "Ended"}
    tries: list[tuple[str, dict[str, Any] | None]] = [
        (f"/board?airport={HERE}", None),
        (f"/people?airport={HERE}", None),
        (f"/rounds?airport={HERE}", None),
        (f"/shifts?airport={HERE}", None),
        (f"/rounds/{walk['id']}", None),
        (f"/shifts/{shift['id']}", None),
        (f"/reports/{report['id']}", None),
        ("/duties", {"post_id": post}),
        ("/duties/assign", place),
        (f"/duties/{duty['id']}/leave", {}),
        ("/rounds", {"patrol_id": patrol}),
        ("/shifts/start", start),
        (f"/shifts/{shift['id']}/handover", {}),
        (f"/shifts/{shift['id']}/accept", ALONE),
        (f"/reports/{report['id']}/notes", note),
        (f"/reports/{report['id']}/close", end),
    ]
    for path, body in tries:
        await w.call(path, body, by=w.second, code=404)
    for query in ("", f"?airport={HERE}"):
        assert (await w.call(f"/reports{query}", by=w.second))["count"] == 0
    board = await w.call("/board", by=w.second)
    assert (board["airport"], board["airports"]) == (THERE, [THERE])
    # The same person's colleague here, and the manager, reach all of it.
    for person in (w.supervisor, w.manager):
        for path, body in tries[:7]:
            await w.call(path, body, by=person)
    assert (await w.call("/board", by=w.manager))["airports"] == BOTH


async def test_only_people_of_the_airport_are_placed_there(split: World) -> None:
    w = split
    post = await w.post()
    people = (await w.call(f"/people?airport={HERE}", by=w.supervisor))["data"]
    assert {p["user_id"] for p in people} == {
        str(p.id) for p in (w.officer, w.supervisor, w.manager)
    }
    body = {"post_id": post, "officer_id": str(w.other.id)}
    await w.call("/duties/assign", body, by=w.supervisor, code=422)


async def test_without_an_airport_there_is_no_board_but_a_report_goes_in(
    w: World,
) -> None:
    await w.post()
    await put(w, w.officer, [], BOTH)
    board = await w.call("/board", by=w.officer)
    assert board["no_airport"] is True
    assert (board["airport"], board["airports"], board["posts"]) == (None, [], [])
    await w.board(by=w.manager)
    report = await w.call("/reports", REPORT, by=w.officer, code=201)
    assert (await w.call(f"/reports/{report['id']}", by=w.officer))["text"]


async def test_the_own_report_of_another_airport_is_read_and_not_closed(
    split: World,
) -> None:
    w = split
    report = await w.call("/reports", REPORT, by=w.second, code=201)
    path = f"/reports/{report['id']}"
    assert (await w.call(path, by=w.second))["in_charge"] is False
    assert (await w.call(path, by=w.supervisor))["in_charge"] is True
    await w.call(f"{path}/close", {"outcome": "Ended", **ALONE}, by=w.second, code=403)
    await w.call(f"{path}/close", {"outcome": "Ended"}, by=w.supervisor)


@pytest.mark.parametrize("all_checked", [False, True])
async def test_taking_an_airport_away_ends_the_post_there_only(
    w: World, all_checked: bool
) -> None:
    await w.take(await w.post(), w.officer)
    walk = {"patrol_id": await w.patrol()}
    started = await w.call("/rounds", walk, by=w.officer, code=201)
    path = f"/rounds/{started['id']}"
    if all_checked:
        for point in started["points"]:
            await w.call(f"{path}/points/{point['id']}", {"result": "ok"}, by=w.officer)
    await w.take(await w.post("Post Z", THERE), w.other)
    for person in (w.officer, w.other):
        await put(w, person, [THERE], BOTH)
    [here] = (await w.board(by=w.manager))["posts"]
    [there] = (await w.board(by=w.manager, airport=THERE))["posts"]
    assert here["officers"] == []
    ended = await w.call(path, by=w.officer)
    assert ended["finished_at"]
    assert ended["stopped_reason"] == (
        None if all_checked else "This person no longer works at this airport."
    )
    assert [o["user_id"] for o in there["officers"]] == [str(w.other.id)]


async def test_only_the_manager_says_where_and_never_over_a_newer_choice(
    w: World,
) -> None:
    path = f"/setup/staff/{w.officer.id}"
    body = {"airports": [HERE], "shown": BOTH}
    for person in (w.owner, w.officer, w.supervisor):
        await w.call(path, body, by=person, method="PUT", code=403)
    first = await put(w, w.officer, [HERE], BOTH)
    assert await put(w, w.officer, [HERE], BOTH) == first  # pressed twice
    await put(w, w.officer, [THERE], BOTH, code=409)
    await put(w, w.plain, [HERE], [], code=404)  # no Security role
    staff = {p["user_id"]: p for p in (await w.call("/setup", by=w.manager))["staff"]}
    assert staff[str(w.officer.id)]["airports"] == [HERE]
    assert staff[str(w.manager.id)]["everywhere"] is True
    assert str(w.plain.id) not in staff


async def test_two_choices_at_once_leave_one_of_them(w: World) -> None:
    await put(w, w.officer, [HERE], BOTH)
    path = f"/setup/staff/{w.officer.id}"
    answers = await asyncio.gather(
        *(
            w.send("PUT", path, {"airports": a, "shown": [HERE]}, by=w.manager)
            for a in (BOTH, [])
        )
    )
    assert sorted(a.status_code for a in answers) == [200, 409]
    [won] = [a.json()["airports"] for a in answers if a.status_code == 200]
    staff = {p["user_id"]: p for p in (await w.call("/setup", by=w.manager))["staff"]}
    assert staff[str(w.officer.id)]["airports"] == won


async def test_a_deleted_account_leaves_the_list(w: World) -> None:
    await on_account_deleted(
        w.db, AccountDeletion(user_id=w.officer.id, now=utc_now(), organisations=())
    )
    await w.db.commit()
    assert not await w.db.scalar(
        select(Workplace.id).where(Workplace.user_id == w.officer.id)
    )
