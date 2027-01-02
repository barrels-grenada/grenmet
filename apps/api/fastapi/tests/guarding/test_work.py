import asyncio
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import delete, event, select, update

from src.auth.models import User
from src.database import async_engine
from src.guarding import reports, shifts
from src.guarding.models import Duty, Shift
from src.organisations import record_links
from src.organisations.models import Membership, MembershipGrant, MembershipStatus
from src.utils.datetime import utc_now
from tests.incidents import support as incidents
from tests.organisations.support import headers_for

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
    relief = {"relieves": duty["id"], "note": "Something to report"}
    taken = await w.take(post, w.other, **relief)
    assert await w.take(post, w.other, **relief) == taken
    await w.take(post, w.other, relieves=duty["id"], note="Different", code=409)
    [row] = (await w.board())["posts"]
    assert [o["user_id"] for o in row["officers"]] == [str(w.other.id)]
    assert row["note"]["text"] == "Something to report"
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
    assert sorted(a.status_code for a in answers) == [201, 409]
    people = [[o["user_id"] for o in p["officers"]] for p in (await w.board())["posts"]]
    assert people == (
        [[], [str(w.officer.id)]]
        if answers[0].status_code == 201
        else [[str(w.other.id)], []]
    )


async def test_a_supervisor_places_only_people_with_a_security_role(w: World) -> None:
    post = await w.post()
    body = {"post_id": post, "officer_id": str(w.officer.id)}
    duty = await w.call("/duties/assign", body, by=w.supervisor, code=201)
    assert duty["officer"]["user_id"] == str(w.officer.id)
    assert await w.call("/duties/assign", body, by=w.supervisor, code=201) == duty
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
    assert await w.call(path, {"note": "Sent home"}, by=w.supervisor) == ended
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
    problem = {"result": "problem", "text": "Something to report"}
    for _ in range(2):
        row = await w.call(points[0], problem, by=w.officer)
    assert (row["points_checked"], row["problems"]) == (1, 1)
    await w.call(points[0], {"result": "ok"}, by=w.officer, code=409)
    reports = await w.call("/reports", by=w.supervisor)
    assert [(r["kind"], r["place"]) for r in reports["data"]] == [("patrol", "Point 1")]
    # Who reads the round reads that there was a problem, not what it was.
    assert "Something to report" not in str(await w.call(path, by=w.other))


async def test_a_round_with_points_missing_needs_a_reason(w: World) -> None:
    path, points = await _round(w)
    await w.call(points[0], {"result": "ok"}, by=w.officer)
    await w.call(f"{path}/finish", {}, by=w.officer, code=422)
    done = await w.call(f"{path}/finish", {"reason": "Called away"}, by=w.officer)
    assert done["stopped_reason"] == "Called away"
    assert (
        await w.call(f"{path}/finish", {"reason": "Called away"}, by=w.officer) == done
    )
    await w.call(f"{path}/finish", {"reason": "Different"}, by=w.officer, code=409)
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
    await w.call(f"{path}/finish", {"reason": "x"}, by=w.other, code=403)


@pytest.mark.parametrize("gone", ["role", "membership", "account"])
async def test_a_supervisor_ends_the_work_of_a_guard_who_is_gone(
    w: World, gone: str
) -> None:
    duty = await w.take(await w.post(), w.officer)
    path, _ = await _round(w)
    if gone == "account":
        w.officer.is_active = False
    else:
        member = (
            await w.db.scalars(
                select(Membership).where(
                    Membership.organisation_id == w.org,
                    Membership.user_id == w.officer.id,
                )
            )
        ).one()
        if gone == "membership":
            member.status = MembershipStatus.REMOVED.value
        await w.db.execute(
            delete(MembershipGrant).where(MembershipGrant.membership_id == member.id)
        )
    await w.db.commit()
    running = await w.call(f"/rounds?airport={HERE}&is_open=true", by=w.supervisor)
    assert [f"/rounds/{r['id']}" for r in running["data"]] == [path]
    await w.call(f"{path}/finish", {}, by=w.supervisor, code=422)
    body = {"reason": "Not here any more"}
    done = await w.call(f"{path}/finish", body, by=w.supervisor)
    assert done["finished_by"]["user_id"] == str(w.supervisor.id)
    assert done["officer"]["user_id"] == str(w.officer.id)
    await w.call(f"/duties/{duty['id']}/leave", {}, by=w.supervisor)
    board = await w.board(w.supervisor)
    assert board["posts"][0]["officers"] == []
    assert board["patrols"][0]["walking"] == 0
    ended = await w.call(f"/rounds?airport={HERE}&is_open=false", by=w.supervisor)
    assert ended["count"] == 1


async def test_nobody_is_placed_whose_account_is_switched_off(w: World) -> None:
    post = await w.post()
    w.officer.is_active = False
    await w.db.commit()
    people = await w.call(f"/people?airport={HERE}", by=w.supervisor)
    assert str(w.officer.id) not in {p["user_id"] for p in people["data"]}
    body = {"post_id": post, "officer_id": str(w.officer.id)}
    await w.call("/duties/assign", body, by=w.supervisor, code=422)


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


async def test_a_repeated_send_makes_one_report(
    w: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    now = datetime(2025, 6, 1, 12, tzinfo=UTC).replace(tzinfo=None)
    monkeypatch.setattr(reports, "utc_now", lambda: now)
    key = uuid.uuid4().hex
    first = await w.call("/reports", REPORT, by=w.officer, code=201, key=key)
    again = await w.call("/reports", REPORT, by=w.officer, code=201, key=key)
    assert again == first
    path = f"/reports/{first['id']}/notes"
    note = {"text": "Something to add"}
    note_key = uuid.uuid4().hex
    added = await w.call(path, note, by=w.officer, code=201, key=note_key)
    assert await w.call(path, note, by=w.officer, code=201, key=note_key) == added
    assert len(added["notes"]) == 1
    other = await w.call("/reports", REPORT, by=w.officer, code=201)
    numbers = [int(r["reference"].rsplit("-", 1)[1]) for r in (first, other)]
    assert numbers == [1, 2]


async def test_report_references_roll_over_at_midnight_in_grenada(
    w: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    now = datetime(2026, 1, 1, 3, 59, 59, tzinfo=UTC).replace(tzinfo=None)
    monkeypatch.setattr(reports, "utc_now", lambda: now)
    first = await w.call("/reports", REPORT, by=w.officer, code=201)
    again = await w.call("/reports", REPORT, by=w.officer, code=201)
    now += timedelta(seconds=1)
    next_year = await w.call("/reports", REPORT, by=w.officer, code=201)
    assert [r["reference"] for r in (first, again, next_year)] == [
        "SEC-2025-0001",
        "SEC-2025-0002",
        "SEC-2026-0001",
    ]


async def test_a_report_is_not_about_the_future(
    w: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    now = datetime(2025, 6, 1, 12, tzinfo=UTC).replace(tzinfo=None)
    monkeypatch.setattr(reports, "utc_now", lambda: now)
    for when in (
        "2099-01-01T00:00:00Z",
        "0001-01-01T00:00:00+04:00",
        "9999-12-31T23:59:00-04:00",
    ):
        body = REPORT | {"happened_at": when}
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
    assert (
        await w.call(f"{path}/close", {"outcome": "Found", **ALONE}, by=w.supervisor)
        == closed
    )
    await w.call(
        f"{path}/close",
        {"outcome": "Found", "alone_reason": "Different"},
        by=w.supervisor,
        code=409,
    )
    assert await w.call(path, by=w.supervisor) == closed
    await w.call(f"{path}/close", {"outcome": "Lost"}, by=w.second, code=409)
    late = await w.call(f"{path}/notes", {"text": "Later"}, by=w.second, code=201)
    assert [note["text"] for note in late["notes"]] == ["Later"]


async def test_another_person_closes_without_a_reason_on_the_record(w: World) -> None:
    made = await w.call("/reports", REPORT, by=w.officer, code=201)
    closed = await w.call(
        f"/reports/{made['id']}/close", {"outcome": "Found", **ALONE}, by=w.supervisor
    )
    assert closed["closed_alone"] is None


async def _open_incident(w: World, by: User, *, airport: str | None) -> str:
    headers = headers_for(by, w.org)
    url = f"{incidents.API}/incidents"
    response = await w.client.post(
        url, headers=headers, json={"title": "Example incident", "airport": airport}
    )
    assert response.status_code == 201, response.text
    incident_id = str(response.json()["id"])
    opened = await w.client.post(f"{url}/{incident_id}/open", headers=headers)
    assert opened.status_code == 200, opened.text
    return incident_id


async def test_an_incident_is_linked_only_by_who_may_read_it(w: World) -> None:
    incident_id = await _open_incident(w, w.owner, airport=HERE)
    made = await w.call("/reports", REPORT, by=w.officer, code=201)
    body = {"incident_id": incident_id}
    path = f"/reports/{made['id']}/incident"
    await w.call(path, body, by=w.officer, method="PUT", code=403)
    await w.call(path, body, by=w.supervisor, method="PUT", code=422)


async def test_report_links_and_choices_match_the_report_airport(w: World) -> None:
    await incidents.grant(w.db, w.org, w.supervisor, "incidents-manager")
    unspecified = await _open_incident(w, w.supervisor, airport=None)
    here = await _open_incident(w, w.supervisor, airport=HERE)
    there = await _open_incident(w, w.supervisor, airport=THERE)
    for page, incident_id in enumerate((here, unspecified), start=1):
        listed = await w.client.get(
            f"{incidents.API}/incidents",
            headers=headers_for(w.supervisor, w.org),
            params={
                "airport_or_unspecified": HERE,
                "status": "open",
                "page": page,
                "size": 1,
            },
        )
        assert listed.status_code == 200, listed.text
        assert listed.json()["count"] == 2
        assert [row["id"] for row in listed.json()["data"]] == [incident_id]
    made = await w.call("/reports", REPORT, by=w.officer, code=201)
    path = f"/reports/{made['id']}/incident"
    await w.call(path, {"incident_id": there}, by=w.supervisor, method="PUT", code=422)
    linked = await w.call(path, {"incident_id": here}, by=w.supervisor, method="PUT")
    assert linked["incident_id"] == here


# --- shifts -------------------------------------------------------------------------


async def test_a_handover_keeps_how_things_stood(w: World) -> None:
    post = await w.post()
    empty = await w.post("Post B")
    start = {"airport": HERE}
    shift = await w.call("/shifts/start", start, by=w.supervisor, code=201)
    await w.call("/shifts/start", start, by=w.supervisor, code=409)
    await w.call("/shifts/start", start, by=w.second, code=409)
    await w.call("/shifts/start", {"airport": THERE}, by=w.second, code=201)
    path = f"/shifts/{shift['id']}"
    await w.take(post, w.officer)
    _, points = await _round(w)
    await w.call(
        points[0], {"result": "problem", "text": "Something to report"}, by=w.officer
    )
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
    assert await w.call(f"{path}/accept", ALONE, by=w.supervisor) == done
    await w.call(
        f"{path}/accept", {"alone_reason": "Different"}, by=w.supervisor, code=409
    )
    assert await w.call(path, by=w.supervisor) == done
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


async def test_retired_patrol_still_counts_in_the_handover(w: World) -> None:
    shift = await w.call("/shifts/start", {"airport": HERE}, by=w.supervisor, code=201)
    path, points = await _round(w)
    for point in points:
        await w.call(point, {"result": "ok"}, by=w.officer)
    done = await w.call(f"{path}/finish", {}, by=w.officer)
    patrol = done["patrol_id"]
    change = {
        "revision": 1,
        "name": "Patrol A",
        "points": ["Point 1"],
        "archived": True,
    }
    await w.call(f"/patrols/{patrol}", change, by=w.manager, method="PATCH")
    await w.call(f"/patrols/{patrol}", change, by=w.manager, method="PATCH", code=409)
    await w.call(
        "/patrols",
        {"airport": HERE, "name": "Patrol A", "points": ["Point 1"]},
        by=w.manager,
        code=409,
    )
    assert (await w.board())["patrols"] == []
    await w.call("/rounds", {"patrol_id": patrol}, by=w.officer, code=409)
    preview = await w.call(f"/shifts/{shift['id']}", by=w.supervisor)
    saved = await w.call(f"/shifts/{shift['id']}/handover", {}, by=w.supervisor)
    assert preview["summary"] == saved["summary"]
    assert [(p["patrol_id"], p["complete"]) for p in saved["summary"]["patrols"]] == [
        (patrol, 1)
    ]


@pytest.mark.parametrize("long_shift", [False, True])
async def test_handover_preview_and_record_keep_the_board_notes(
    w: World, long_shift: bool
) -> None:
    first, second = await w.post("Post A"), await w.post("Post B")
    duty = await w.take(first, w.officer)
    await w.call(f"/duties/{duty['id']}/leave", {"note": "Before"}, by=w.officer)
    shift = await w.call("/shifts/start", {"airport": HERE}, by=w.supervisor, code=201)
    if long_shift:
        now = utc_now()
        await w.db.execute(
            update(Shift)
            .where(Shift.id == uuid.UUID(shift["id"]))
            .values(started_at=now - timedelta(hours=26))
        )
        await w.db.execute(
            update(Duty)
            .where(Duty.id == uuid.UUID(duty["id"]))
            .values(
                started_at=now - timedelta(hours=26), ended_at=now - timedelta(hours=25)
            )
        )
        await w.db.commit()
    duty = await w.take(second, w.officer)
    await w.call(f"/duties/{duty['id']}/leave", {"note": "During"}, by=w.officer)
    await w.call("/reports", REPORT, by=w.officer, code=201)
    expected = [(p["note"] or {}).get("text") for p in (await w.board())["posts"]]
    assert expected == [None if long_shift else "Before", "During"]
    path = f"/shifts/{shift['id']}"
    preview = (await w.call(path, by=w.supervisor))["summary"]
    officer = (await w.call(path, by=w.officer))["summary"]
    assert officer["reports_written"] is None
    assert officer["reports_open"] is None
    saved = (await w.call(f"{path}/handover", {}, by=w.supervisor))["summary"]
    assert [p["note"] for p in saved["posts"]] == expected
    assert saved["reports_written"] == 1
    assert preview == saved


async def test_two_people_hand_over_then_two_accept(w: World) -> None:
    shift = await w.call("/shifts/start", {"airport": HERE}, by=w.supervisor, code=201)
    path = f"/shifts/{shift['id']}"
    people = (w.supervisor, w.second)
    answers = await asyncio.gather(
        *(
            w.send("POST", f"{path}/handover", {"note": f"Note {i}"}, by=person)
            for i, person in enumerate(people)
        )
    )
    assert sorted(a.status_code for a in answers) == [200, 409]
    winner = next(i for i, a in enumerate(answers) if a.status_code == 200)
    handed = await w.call(path, by=w.supervisor)
    assert handed == answers[winner].json()
    assert handed["handed_over_by"]["user_id"] == str(people[winner].id)
    assert handed["note"] == f"Note {winner}"

    readers = (people[1 - winner], w.manager)
    answers = await asyncio.gather(
        *(w.send("POST", f"{path}/accept", {}, by=person) for person in readers)
    )
    assert sorted(a.status_code for a in answers) == [200, 409]
    winner = next(i for i, a in enumerate(answers) if a.status_code == 200)
    accepted = await w.call(path, by=w.supervisor)
    assert accepted == answers[winner].json()
    # A reason that is not needed is not kept, so it does not refuse a second press.
    again = await w.call(f"{path}/accept", ALONE, by=readers[winner])
    assert again == accepted
    assert accepted["accepted_by"]["user_id"] == str(readers[winner].id)
    assert accepted["summary"] == handed["summary"]


async def test_only_a_new_link_needs_an_open_incident(w: World) -> None:
    await incidents.grant(w.db, w.org, w.supervisor, "incidents-manager")
    headers = headers_for(w.supervisor, w.org)
    url = f"{incidents.API}/incidents"
    created = await w.client.post(
        url, headers=headers, json={"title": "Something to report"}
    )
    assert created.status_code == 201, created.text
    incident = created.json()["id"]
    body = {"incident_id": incident}
    first = await w.call("/reports", REPORT, by=w.officer, code=201)
    second = await w.call("/reports", REPORT, by=w.officer, code=201)
    path = f"/reports/{first['id']}"
    link = f"{path}/incident"
    await w.call(link, body, by=w.supervisor, method="PUT", code=422)
    assert (
        await w.client.post(f"{url}/{incident}/open", headers=headers)
    ).status_code == 200
    linked = await w.call(link, body, by=w.supervisor, method="PUT")
    assert linked["incident_id"] == incident
    await w.call(
        link,
        {"incident_id": "inc_0123456789abcdef"},
        by=w.supervisor,
        method="PUT",
        code=409,
    )
    assert (
        await w.client.post(f"{url}/{incident}/close", headers=headers)
    ).status_code == 200
    assert await w.call(link, body, by=w.supervisor, method="PUT") == linked
    assert await w.call(path, by=w.supervisor) == linked
    await w.call(
        f"/reports/{second['id']}/incident",
        body,
        by=w.supervisor,
        method="PUT",
        code=422,
    )
    assert (await w.call(f"/reports/{second['id']}", by=w.supervisor))[
        "incident_id"
    ] is None
    # Nobody can name the open incidents as a kind of their own, for example in a case.
    assert record_links.is_known("incidents.incident")
    assert not record_links.is_known("incidents.open_incident")


async def test_readable_text_error_names_the_field(w: World) -> None:
    response = await w.send("POST", "/reports", REPORT | {"place": "..."}, by=w.officer)
    assert response.status_code == 422
    message = response.json()["errors"][0]["msg"].lower()
    assert "place" in message
    assert "letter or number" in message


async def test_running_round_survives_retiring_the_only_patrol(w: World) -> None:
    patrol = await w.patrol()
    walk = await w.call("/rounds", {"patrol_id": patrol}, by=w.officer, code=201)
    change = {
        "revision": 1,
        "name": "Patrol A",
        "points": ["Point 1"],
        "archived": True,
    }
    await w.call(f"/patrols/{patrol}", change, by=w.manager, method="PATCH")
    board = await w.call("/board", by=w.officer)
    # The airport stays in sight for as long as somebody walks there.
    assert board["airports"] == [HERE]
    assert board["my_round_id"] == walk["id"]
    path = f"/rounds/{board['my_round_id']}"
    for point in walk["points"]:
        await w.call(f"{path}/points/{point['id']}", {"result": "ok"}, by=w.officer)
    finished = await w.call(f"{path}/finish", {}, by=w.officer)
    assert finished["finished_at"]
    board = await w.call("/board", by=w.officer)
    assert (board["my_round_id"], board["airport"]) == (None, None)


async def test_an_unaccepted_handover_stays_in_sight_without_a_post(w: World) -> None:
    post = await w.post()
    shift = await w.call("/shifts/start", {"airport": HERE}, by=w.supervisor, code=201)
    change = {"revision": 1, "name": "Post A", "archived": True}
    await w.call(f"/posts/{post}", change, by=w.manager, method="PATCH")
    board = await w.call("/board", by=w.supervisor)
    assert (board["airports"], board["shift"]["id"]) == ([HERE], shift["id"])
    path = f"/shifts/{shift['id']}"
    await w.call(f"{path}/handover", {}, by=w.supervisor)
    board = await w.call("/board", by=w.second)
    assert board["airports"] == [HERE]
    assert board["airport"] == HERE
    assert board["handover"]["id"] == shift["id"]
    await w.call(f"{path}/accept", {}, by=w.second)
    assert (await w.call("/board", by=w.supervisor))["airports"] == []


async def test_a_retired_post_with_a_recent_note_stays_in_sight(
    w: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    post = await w.post()
    duty = await w.take(post, w.officer)
    change = {"revision": 1, "name": "Post A", "archived": True}
    await w.call(f"/posts/{post}", change, by=w.manager, method="PATCH")
    await w.call(
        f"/duties/{duty['id']}/leave", {"note": "For next shift"}, by=w.officer
    )
    board = await w.call("/board", by=w.supervisor)
    assert board["airport"] == HERE
    [shown] = board["posts"]
    assert shown["id"] == post
    assert shown["archived"] is True
    assert shown["officers"] == []
    assert shown["note"]["text"] == "For next shift"

    shift = await w.call("/shifts/start", {"airport": HERE}, by=w.supervisor, code=201)
    path = f"/shifts/{shift['id']}"
    preview = await w.call(path, by=w.supervisor)
    saved = await w.call(f"{path}/handover", {}, by=w.supervisor)
    [summary_post] = saved["summary"]["posts"]
    assert summary_post["post_id"] == post
    assert summary_post["note"] == "For next shift"
    assert preview["summary"]["posts"] == [summary_post]

    later = utc_now() + timedelta(hours=24)
    monkeypatch.setattr(shifts, "utc_now", lambda: later)
    assert (await w.board(by=w.supervisor))["posts"] == []
    assert (await w.call(path, by=w.supervisor))["summary"]["posts"] == [summary_post]


async def test_starting_a_round_locks_the_patrol(w: World) -> None:
    patrol = await w.patrol()
    locks = []

    def capture(*args: object) -> None:
        statement = str(args[2])
        if "FROM guarding.patrol" in statement and "FOR UPDATE" in statement:
            locks.append(statement)

    engine = async_engine.sync_engine
    event.listen(engine, "before_cursor_execute", capture)
    try:
        await w.call("/rounds", {"patrol_id": patrol}, by=w.officer, code=201)
    finally:
        event.remove(engine, "before_cursor_execute", capture)
    assert len(locks) == 1


async def test_a_handover_shows_the_moment_it_names(w: World) -> None:
    """Who leaves, relieves or reports while the handover is written comes after it."""
    post, patrol = await w.post(), await w.patrol()
    await w.call("/shifts/start", {"airport": HERE}, by=w.supervisor, code=201)
    duty = await w.take(post, w.officer)
    walk = await w.call("/rounds", {"patrol_id": patrol}, by=w.officer, code=201)
    moment = utc_now()
    relief = {"relieves": duty["id"], "note": "Later"}
    await w.take(post, w.other, **relief)
    await w.call(f"/rounds/{walk['id']}/finish", {"reason": "Later"}, by=w.officer)
    await w.call("/reports", REPORT, by=w.officer, code=201)
    shift = (await w.db.scalars(select(Shift))).one()
    then = await shifts._summary(w.db, shift, moment)
    assert then.posts[0].officer_ids == [w.officer.id]
    assert then.posts[0].note is None
    assert (then.patrols[0].walking, then.patrols[0].stopped) == (1, 0)
    assert (then.reports_written, then.reports_open) == (0, 0)
    report_queries = []

    def capture(*args: object) -> None:
        statement = str(args[2])
        if "FROM guarding.report" in statement:
            report_queries.append(statement)

    engine = async_engine.sync_engine
    event.listen(engine, "before_cursor_execute", capture)
    try:
        now = await shifts._summary(w.db, shift, utc_now())
    finally:
        event.remove(engine, "before_cursor_execute", capture)
    assert len(report_queries) == 1
    assert now.posts[0].officer_ids == [w.other.id]
    assert (now.patrols[0].walking, now.patrols[0].stopped) == (0, 1)
    assert (now.reports_written, now.reports_open) == (1, 1)
