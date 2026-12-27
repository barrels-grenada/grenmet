import asyncio
import uuid

import pytest

from .support import ALONE, HERE, REPORT, THERE, World

pytestmark = pytest.mark.asyncio


# --- posts --------------------------------------------------------------------------


async def test_taking_a_post_leaves_the_one_before(w: World) -> None:
    first, second = await w.post("Post A"), await w.post("Post B")
    await w.take(first, w.officer)
    await w.take(second, w.officer)
    a, b = (await w.board())["posts"]
    assert a["officers"] == []
    assert [o["is_me"] for o in b["officers"]] == [True]


async def test_taking_the_same_post_twice_is_one_duty(w: World) -> None:
    post = await w.post()
    assert await w.take(post, w.officer) == await w.take(post, w.officer)


async def test_two_presses_at_once_leave_one_duty(w: World) -> None:
    first, second = await w.post("Post A"), await w.post("Post B")
    answers = await asyncio.gather(
        *(
            w.send("POST", "/duties", {"post_id": post}, by=w.officer)
            for post in (first, second)
        )
    )
    assert {a.status_code for a in answers} <= {201, 409}
    posts = (await w.board())["posts"]
    assert sum(len(post["officers"]) for post in posts) == 1


async def test_relief_ends_the_other_duty_and_passes_the_note_on(w: World) -> None:
    post = await w.post()
    duty = await w.take(post, w.officer)
    await w.take(post, w.other, relieves=duty["id"], note="The gate sticks")
    [row] = (await w.board())["posts"]
    assert [o["user_id"] for o in row["officers"]] == [str(w.other.id)]
    assert row["note"]["text"] == "The gate sticks"
    # Somebody was a moment too late with the same relief.
    await w.take(post, w.supervisor, relieves=duty["id"], code=409)


async def test_two_people_change_posts_with_each_other(w: World) -> None:
    first, second = await w.post("Post A"), await w.post("Post B")
    one = await w.take(first, w.officer)
    two = await w.take(second, w.other)
    answers = await asyncio.gather(
        w.send(
            "POST", "/duties", {"post_id": second, "relieves": two["id"]}, by=w.officer
        ),
        w.send(
            "POST", "/duties", {"post_id": first, "relieves": one["id"]}, by=w.other
        ),
    )
    assert {a.status_code for a in answers} <= {201, 409}
    people = [o["user_id"] for p in (await w.board())["posts"] for o in p["officers"]]
    assert len(people) == len(set(people))


async def test_a_supervisor_places_only_people_with_a_security_role(w: World) -> None:
    post = await w.post()
    body = {"post_id": post, "officer_id": str(w.officer.id)}
    duty = await w.call("/duties/assign", body, by=w.supervisor, code=201)
    assert duty["officer"]["user_id"] == str(w.officer.id)
    body["officer_id"] = str(w.plain.id)
    await w.call("/duties/assign", body, by=w.supervisor, code=422)
    people = (await w.call(f"/people?airport={HERE}", by=w.supervisor))["data"]
    assert str(w.plain.id) not in {p["user_id"] for p in people}


async def test_only_a_supervisor_ends_another_persons_duty(w: World) -> None:
    duty = await w.take(await w.post(), w.officer)
    path = f"/duties/{duty['id']}/leave"
    await w.call(path, {}, by=w.other, code=403)
    ended = await w.call(path, {"note": "Sent home"}, by=w.supervisor)
    assert ended["ended_at"]
    # The officer's own note comes too late: say so, never lose it silently.
    await w.call(path, {"note": "Another note"}, by=w.officer, code=409)


async def test_a_post_out_of_use_takes_nobody(w: World) -> None:
    post = await w.post()
    change = {"revision": 1, "name": "Post A", "archived": True}
    await w.call(f"/posts/{post}", change, by=w.manager, method="PATCH")
    await w.take(post, w.officer, code=409)
    await w.call(f"/posts/{post}", change, by=w.manager, method="PATCH", code=409)
    await w.call("/posts", {"airport": HERE, "name": "Post A"}, by=w.manager, code=409)


# --- rounds -------------------------------------------------------------------------


async def _round(w: World) -> tuple[str, list[str]]:
    patrol = await w.patrol()
    row = await w.call("/rounds", {"patrol_id": patrol}, by=w.officer, code=201)
    again = await w.call("/rounds", {"patrol_id": patrol}, by=w.officer, code=201)
    assert again["id"] == row["id"]
    path = f"/rounds/{row['id']}"
    return path, [f"{path}/points/{point['id']}" for point in row["points"]]


async def test_a_problem_on_a_round_becomes_one_report(w: World) -> None:
    path, points = await _round(w)
    await w.call(points[0], {"result": "problem"}, by=w.officer, code=422)
    problem = {"result": "problem", "text": "The fence is cut"}
    for _ in range(2):
        row = await w.call(points[0], problem, by=w.officer)
    assert (row["points_checked"], row["problems"]) == (1, 1)
    await w.call(points[0], {"result": "ok"}, by=w.officer, code=409)
    reports = await w.call("/reports", by=w.supervisor)
    assert [(r["kind"], r["place"]) for r in reports["data"]] == [("patrol", "Point 1")]
    # Who reads the round reads that there was a problem, not what it was.
    assert "fence" not in str(await w.call(path, by=w.other))


async def test_a_round_with_points_missing_needs_a_reason(w: World) -> None:
    path, points = await _round(w)
    await w.call(points[0], {"result": "ok"}, by=w.officer)
    await w.call(f"{path}/finish", {}, by=w.officer, code=422)
    done = await w.call(f"{path}/finish", {"reason": "Called away"}, by=w.officer)
    assert done["stopped_reason"] == "Called away"
    await w.call(points[1], {"result": "ok"}, by=w.officer, code=409)
    [patrol] = (await w.board())["patrols"]
    assert (patrol["complete"], patrol["stopped"], patrol["walking"]) == (0, 1, 0)


async def test_a_complete_round_counts_and_keeps_no_reason(w: World) -> None:
    path, points = await _round(w)
    for point in points:
        await w.call(point, {"result": "ok"}, by=w.officer)
    done = await w.call(f"{path}/finish", {"reason": "Not needed"}, by=w.officer)
    assert done["stopped_reason"] is None
    [patrol] = (await w.board())["patrols"]
    assert (patrol["complete"], patrol["stopped"]) == (1, 0)
    assert (await w.call(f"/rounds?airport={HERE}", by=w.other))["count"] == 1


async def test_only_the_person_who_walks_writes_in_a_round(w: World) -> None:
    path, points = await _round(w)
    await w.call(points[0], {"result": "ok"}, by=w.supervisor, code=404)
    await w.call(f"{path}/finish", {"reason": "x"}, by=w.supervisor, code=404)


# --- reports ------------------------------------------------------------------------


async def test_an_officer_reads_only_their_own_reports(w: World) -> None:
    made = await w.call("/reports", REPORT, by=w.officer, code=201)
    path = f"/reports/{made['id']}"
    await w.call(path, by=w.other, code=404)
    await w.call(f"{path}/notes", {"text": "x"}, by=w.other, code=404)
    assert (await w.call("/reports", by=w.other))["count"] == 0
    assert (await w.call("/reports", by=w.officer))["count"] == 1
    assert (await w.call(path, by=w.supervisor))["text"] == REPORT["text"]
    assert (await w.board(w.officer))["reports_open"] is None
    assert (await w.board(w.supervisor))["reports_open"] == 1


async def test_a_repeated_send_makes_one_report(w: World) -> None:
    key = uuid.uuid4().hex
    first = await w.call("/reports", REPORT, by=w.officer, code=201, key=key)
    again = await w.call("/reports", REPORT, by=w.officer, code=201, key=key)
    assert again == first
    other = await w.call("/reports", REPORT, by=w.officer, code=201)
    numbers = [int(r["reference"].rsplit("-", 1)[1]) for r in (first, other)]
    assert numbers == [1, 2]


async def test_a_report_is_not_about_the_future(w: World) -> None:
    body = REPORT | {"happened_at": "2099-01-01T00:00:00Z"}
    await w.call("/reports", body, by=w.officer, code=422)


async def test_signs_that_nobody_sees_are_no_reason(w: World) -> None:
    report = await w.call("/reports", REPORT, by=w.supervisor, code=201)
    body = {"outcome": "Ended", "alone_reason": "\u2800\u200b"}
    await w.call(f"/reports/{report['id']}/close", body, by=w.supervisor, code=422)


async def test_an_officer_reads_a_handover_without_the_number_of_reports(
    w: World,
) -> None:
    await w.call("/reports", REPORT, by=w.other, code=201)
    shift = await w.call("/shifts/start", {"airport": HERE}, by=w.supervisor, code=201)
    path = f"/shifts/{shift['id']}"
    await w.call(f"{path}/handover", {}, by=w.supervisor)
    for person, known in ((w.officer, None), (w.supervisor, 1)):
        summary = (await w.call(path, by=person))["summary"]
        assert summary["reports_open"] == known


async def test_the_writer_closes_only_with_a_reason(w: World) -> None:
    made = await w.call("/reports", REPORT, by=w.supervisor, code=201)
    path = f"/reports/{made['id']}"
    await w.call(f"{path}/close", {"outcome": "Found"}, by=w.officer, code=403)
    await w.call(f"{path}/close", {"outcome": "Found"}, by=w.supervisor, code=409)
    closed = await w.call(
        f"{path}/close", {"outcome": "Found", **ALONE}, by=w.supervisor
    )
    assert closed["closed_alone"] == ALONE["alone_reason"]
    await w.call(f"{path}/close", {"outcome": "Lost"}, by=w.second, code=409)
    late = await w.call(f"{path}/notes", {"text": "Later"}, by=w.second, code=201)
    assert [note["text"] for note in late["notes"]] == ["Later"]


async def test_another_person_closes_without_a_reason_on_the_record(w: World) -> None:
    made = await w.call("/reports", REPORT, by=w.officer, code=201)
    closed = await w.call(
        f"/reports/{made['id']}/close", {"outcome": "Found", **ALONE}, by=w.supervisor
    )
    assert closed["closed_alone"] is None


async def test_an_incident_is_linked_only_by_who_may_read_it(w: World) -> None:
    made = await w.call("/reports", REPORT, by=w.officer, code=201)
    body = {"incident_id": "inc_0123456789abcdef"}
    path = f"/reports/{made['id']}/incident"
    await w.call(path, body, by=w.officer, method="PUT", code=403)
    await w.call(path, body, by=w.supervisor, method="PUT", code=422)


# --- shifts -------------------------------------------------------------------------


async def test_a_handover_keeps_how_things_stood(w: World) -> None:
    post = await w.post()
    empty = await w.post("Post B")
    start = {"airport": HERE}
    shift = await w.call("/shifts/start", start, by=w.supervisor, code=201)
    await w.call("/shifts/start", start, by=w.second, code=409)
    await w.call("/shifts/start", {"airport": THERE}, by=w.second, code=201)
    path = f"/shifts/{shift['id']}"
    await w.take(post, w.officer)
    _, points = await _round(w)
    await w.call(points[0], {"result": "problem", "text": "Cut"}, by=w.officer)
    await w.call(f"{path}/accept", {}, by=w.second, code=409)
    await w.call(f"{path}/handover", {"note": "Quiet"}, by=w.officer, code=403)
    for _ in range(2):
        done = await w.call(f"{path}/handover", {"note": "Quiet"}, by=w.supervisor)
    await w.call(f"{path}/handover", {"note": "Other"}, by=w.second, code=409)
    summary = done["summary"]
    assert [(p["post_id"], len(p["officers"])) for p in summary["posts"]] == [
        (post, 1),
        (empty, 0),
    ]
    assert [p["walking"] for p in summary["patrols"]] == [1]
    assert (summary["reports_written"], summary["reports_open"]) == (1, 1)
    # Later work does not change it, and the next shift starts without an acceptance.
    await w.take(empty, w.other)
    await w.call("/shifts/start", start, by=w.second, code=201)
    assert (await w.call(path, by=w.supervisor))["summary"] == summary
    board = await w.board()
    assert board["handover"]["id"] == shift["id"]
    assert board["handover"]["accepted_at"] is None


async def test_who_hands_over_accepts_only_with_a_reason(w: World) -> None:
    shift = await w.call("/shifts/start", {"airport": HERE}, by=w.supervisor, code=201)
    path = f"/shifts/{shift['id']}"
    await w.call(f"{path}/handover", {}, by=w.supervisor)
    await w.call(f"{path}/accept", {}, by=w.supervisor, code=409)
    done = await w.call(f"{path}/accept", ALONE, by=w.supervisor)
    assert done["accepted_alone"] == ALONE["alone_reason"]
    await w.call(f"{path}/accept", {}, by=w.second, code=409)


async def test_two_people_start_one_shift(w: World) -> None:
    answers = await asyncio.gather(
        *(
            w.send("POST", "/shifts/start", {"airport": HERE}, by=person)
            for person in (w.supervisor, w.second)
        )
    )
    assert sorted(a.status_code for a in answers) == [201, 409]


async def test_the_board_opens_where_the_person_stands(w: World) -> None:
    assert (await w.call("/board", by=w.officer))["airport"] is None
    await w.post()
    there = await w.post("Post C", THERE)
    assert (await w.call("/board", by=w.officer))["airport"] == HERE
    await w.take(there, w.officer)
    board = await w.call("/board", by=w.officer)
    assert (board["airport"], board["airports"]) == (THERE, [HERE, THERE])
