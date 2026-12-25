"""The supervisor's shift overview, and visits a phone sends late (#2893)."""

from collections.abc import Callable
from datetime import date, datetime, time, timedelta
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import Engine, text

from src.janitorial.shifts import overview
from src.janitorial.work import problems, qr

from .test_cleaner_api import TODAY, WORK, _at, _roster
from .test_portal_api import BASE, MANAGER, SUPERVISOR, Accounts

Clock = Callable[[datetime], None]
Api = Callable[..., httpx.AsyncClient]

pytestmark = pytest.mark.usefixtures("clock")
TOMORROW = TODAY + timedelta(days=1)


@pytest.fixture(autouse=True)
def names(monkeypatch: pytest.MonkeyPatch, accounts: Accounts) -> None:
    monkeypatch.setattr(overview, "auth_service", accounts)
    monkeypatch.setattr(problems, "auth_service", accounts)


async def _pattern_id(api: Api, name: str = "Day") -> int:
    async with api(*MANAGER) as client:
        board = await client.get(
            f"{BASE}/shifts",
            params={"site": "GND", "from": str(TODAY), "to": str(TODAY)},
        )
    return next(p["id"] for p in board.json()["patterns"] if p["name"] == name)


async def _view(
    api: Api,
    pattern_id: int,
    building: int = 1,
    day: object = TODAY,
    keys: tuple[str, ...] = MANAGER,
    user_id: UUID | None = None,
) -> httpx.Response:
    async with api(*keys, user_id=user_id) as client:
        return await client.get(
            f"{BASE}/buildings/{building}/shift-overview",
            params={"date": str(day), "shiftPatternId": pattern_id},
        )


async def _statuses(api: Api, pattern_id: int, **kwargs: Any) -> dict[int, str]:
    response = await _view(api, pattern_id, **kwargs)
    assert response.status_code == 200, response.text
    return {row["areaId"]: row["status"] for row in response.json()["areas"]}


async def _scan(api: Api, user_id: UUID, **extra: object) -> httpx.Response:
    async with api(*WORK, user_id=user_id) as client:
        return await client.post(
            f"{BASE}/me/visits",
            json={"qrToken": qr.sign_area("GND-A0010"), **extra},
        )


async def _done(api: Api, user_id: UUID, visit_id: str) -> None:
    async with api(*WORK, user_id=user_id) as client:
        done = await client.post(f"{BASE}/me/visits/{visit_id}/complete")
    assert done.status_code == 200, done.text


def _stamp(engine: Engine, visit_id: str, at: datetime) -> None:
    """Visit times are the database's clock; put one on the test's clock."""
    with engine.begin() as connection:
        connection.execute(
            text(
                "UPDATE visits SET started_at = :at, completed_at ="
                " CASE WHEN completed_at IS NULL THEN NULL ELSE :at END"
                " WHERE id = :id"
            ),
            {"at": at, "id": visit_id},
        )


async def _area(api: Api, pattern_id: int, area_id: int) -> dict[str, Any]:
    body = (await _view(api, pattern_id)).json()
    return next(row for row in body["areas"] if row["areaId"] == area_id)


async def test_a_supervisor_sees_each_areas_state_who_and_open_problems(
    api: Api, accounts: Accounts, clock: Clock, fresh_weather_engine: Engine
) -> None:
    clock(_at(TODAY, time(9, 0)))
    ids = await _roster(api, accounts)
    day = await _pattern_id(api)
    visit = (await _scan(api, ids["maria"])).json()["id"]
    await _done(api, ids["maria"], visit)
    _stamp(fresh_weather_engine, visit, _at(TODAY, time(9, 0)))
    async with api(*WORK, user_id=ids["maria"]) as client:
        await client.post(
            f"{BASE}/me/problems",
            json={"areaId": 11, "category": "spill", "description": "Wet floor"},
        )
    body = (await _view(api, day)).json()
    restrooms, hall = body["areas"]
    assert (restrooms["status"], hall["status"]) == ("done", "due")
    assert [p["name"] for p in restrooms["visitedBy"]] == ["Maria Joseph"]
    assert [p["name"] for p in hall["assigned"]] == ["Maria Joseph"]
    assert hall["visitedBy"] == []
    assert (restrooms["openProblems"], hall["openProblems"]) == (0, 1)
    assert restrooms["sentLater"] is False
    assert (restrooms["rhythmMinutes"], hall["rhythmMinutes"]) == (15, None)
    assert restrooms["dueAt"] == f"{TODAY}T13:15:00Z"
    assert hall["dueAt"] == f"{TODAY}T18:00:00Z"
    assert hall["assigned"][0]["lastScanArea"] == "Restrooms"
    assert body["cleanersRostered"] == 1
    assert body["counts"] == {
        "done": 1,
        "underWay": 0,
        "unfinished": 0,
        "due": 1,
        "late": 0,
        "missed": 0,
        "notPlanned": 0,
        "unknown": 0,
        "openProblems": 1,
    }


async def test_a_supervisor_of_one_building_sees_nothing_of_another(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    clock(_at(TODAY, time(9, 0)))
    await _roster(api, accounts)
    day = await _pattern_id(api)
    boss = accounts.add("sup@gaa.example.com", "Sam", "Supervisor")
    none = await _view(api, day, keys=SUPERVISOR, user_id=boss.id)
    async with api(*MANAGER) as client:
        await client.post(
            f"{BASE}/grants",
            json={"email": "sup@gaa.example.com", "buildingIds": [1]},
        )
    own = await _view(api, day, keys=SUPERVISOR, user_id=boss.id)
    other = await _view(api, day, building=2, keys=SUPERVISOR, user_id=boss.id)
    unknown = await _view(api, day, building=999, keys=SUPERVISOR, user_id=boss.id)
    assert [none.status_code, own.status_code] == [404, 200]
    assert [other.status_code, unknown.status_code] == [404, 404]
    assert other.json()["detail"] == unknown.json()["detail"]
    assert [row["areaId"] for row in own.json()["areas"]] == [10, 11]
    counts = own.json()["counts"]
    # Nobody has been heard from, so the restrooms' passed time is not "late".
    assert (counts["due"], counts["unknown"], counts["late"]) == (1, 1, 0)


async def test_cleaners_cannot_read_it_and_bad_input_is_refused(
    api: Api, accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    day = await _pattern_id(api)
    for keys in (WORK, ()):
        refused = await _view(api, day, keys=keys, user_id=ids["maria"])
        assert refused.status_code == 403
    assert (await _view(api, 999999)).status_code == 404
    assert (await _view(api, 0)).status_code == 422
    assert (await _view(api, day, day="not-a-day")).status_code == 422
    assert (await _view(api, day, day="9999-12-31")).status_code == 422


async def test_late_after_its_due_time_and_missed_once_the_window_closes(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    ids = await _roster(api, accounts)
    day = await _pattern_id(api)
    assert (await _scan(api, ids["maria"])).status_code == 201
    # The hall has no rhythm in the plan: it is due by the end of the shift.
    for at, expected, minutes in (
        (time(14, 0), "due", None),
        (time(14, 12), "late", 12),
        (time(14, 30), "late", 30),
        (time(14, 31), "missed", None),
    ):
        clock(_at(TODAY, at))
        hall = await _area(api, day, 11)
        assert (hall["status"], hall["minutesLate"]) == (expected, minutes), at


async def test_an_areas_rhythm_brings_it_due_again(
    api: Api, accounts: Accounts, clock: Clock, fresh_weather_engine: Engine
) -> None:
    clock(_at(TODAY, time(9, 0)))
    ids = await _roster(api, accounts)
    day = await _pattern_id(api)
    visit = (await _scan(api, ids["maria"])).json()["id"]
    await _done(api, ids["maria"], visit)
    _stamp(fresh_weather_engine, visit, _at(TODAY, time(9, 0)))
    clock(_at(TODAY, time(9, 15)))
    assert (await _area(api, day, 10))["status"] == "done"
    clock(_at(TODAY, time(9, 18)))
    restrooms = await _area(api, day, 10)
    assert (restrooms["status"], restrooms["minutesLate"]) == ("late", 3)
    # A shift that closed with a visit is done, however often it was due.
    clock(_at(TODAY, time(15, 0)))
    assert (await _area(api, day, 10))["status"] == "done"


async def test_without_word_from_the_cleaner_nothing_is_called_missed(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    ids = await _roster(api, accounts)
    day = await _pattern_id(api)
    async with api(*WORK, user_id=ids["maria"]) as client:
        shift = (await client.get(f"{BASE}/me/shift-assignments")).json()[0]
    clock(_at(TODAY, time(14, 31)))
    assert await _statuses(api, day) == {10: "unknown", 11: "unknown"}
    clock(_at(TODAY, time(10, 0)))
    async with api(*WORK, user_id=ids["maria"]) as client:
        clocked = await client.post(
            f"{BASE}/me/shift-assignments/{shift['id']}/clock-in", json={}
        )
    assert clocked.status_code == 201, clocked.text
    clock(_at(TODAY, time(14, 31)))
    assert await _statuses(api, day) == {10: "missed", 11: "missed"}


async def test_a_last_scan_in_another_building_stays_hidden(
    api: Api, accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    day = await _pattern_id(api)
    async with api(*MANAGER) as client:
        board = (
            await client.get(
                f"{BASE}/shifts",
                params={"site": "GND", "from": str(TODAY), "to": str(TODAY)},
            )
        ).json()
        zone = next(z for z in board["zones"] if z["areaIds"] == [10, 11])
        await client.patch(
            f"{BASE}/zones/{zone['id']}",
            json={
                "name": zone["name"],
                "areaIds": [10, 11, 20],
                "active": True,
                "expectedRevision": zone["revision"],
            },
        )
    async with api(*WORK, user_id=ids["maria"]) as client:
        sent = await client.post(
            f"{BASE}/me/visits", json={"qrToken": qr.sign_area("GND-A0020")}
        )
    assert sent.status_code == 201, sent.text
    boss = accounts.add("sup@gaa.example.com", "Sam", "Supervisor")
    async with api(*MANAGER) as client:
        await client.post(
            f"{BASE}/grants",
            json={"email": "sup@gaa.example.com", "buildingIds": [1]},
        )
    body = (await _view(api, day, keys=SUPERVISOR, user_id=boss.id)).json()
    (person,) = body["areas"][0]["assigned"]
    assert (person["lastScanArea"], person["lastScanAt"]) == (None, None)


async def test_the_last_scan_is_the_last_one_made_not_the_last_to_arrive(
    api: Api, accounts: Accounts, clock: Clock, fresh_weather_engine: Engine
) -> None:
    ids = await _roster(api, accounts)
    day = await _pattern_id(api)
    clock(_at(TODAY, time(10, 0)))
    newer = await _scan(api, ids["maria"])
    _stamp(fresh_weather_engine, newer.json()["id"], _at(TODAY, time(10, 0)))
    clock(_at(TODAY, time(10, 30)))
    async with api(*WORK, user_id=ids["maria"]) as client:
        older = await client.post(
            f"{BASE}/me/visits",
            json={
                "qrToken": qr.sign_area("GND-A0011"),
                "scannedAt": _at(TODAY, time(9, 0)).isoformat(),
            },
        )
    assert older.status_code == 201, older.text
    _stamp(fresh_weather_engine, older.json()["id"], _at(TODAY, time(10, 30)))
    row = await _area(api, day, 10)
    (person,) = row["assigned"]
    assert person["lastScanArea"] == newer.json()["areaName"]
    assert datetime.fromisoformat(person["lastScanAt"]) == _at(TODAY, time(10, 0))


async def test_the_supervisors_note_stays_with_supervisors(
    api: Api, accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    async with api(*WORK, user_id=ids["maria"]) as client:
        made = await client.post(
            f"{BASE}/me/problems",
            json={"areaId": 11, "category": "spill", "description": "Wet floor"},
        )
    async with api(*MANAGER) as client:
        done = await client.post(
            f"{BASE}/problems/{made.json()['id']}/resolve",
            json={"note": "Dried and signed."},
        )
    assert done.json()["resolutionNote"] == "Dried and signed."
    async with api(*WORK, user_id=ids["maria"]) as client:
        (mine,) = (await client.get(f"{BASE}/me/problems")).json()
    assert mine["status"] == "resolved"
    for body in (made.json(), mine):
        assert "resolutionNote" not in body


async def test_a_night_shift_keeps_its_date_across_midnight(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    clock(_at(TODAY, time(23, 0)))
    ids = await _roster(api, accounts, starts="22:00", ends="06:00")
    night = await _pattern_id(api)
    assert (await _scan(api, ids["maria"])).status_code == 201
    clock(_at(TOMORROW, time(1, 59)))
    assert await _statuses(api, night) == {10: "under_way", 11: "due"}
    clock(_at(TOMORROW, time(6, 1)))
    assert (await _statuses(api, night))[11] == "late"
    clock(_at(TOMORROW, time(6, 31)))
    assert await _statuses(api, night) == {10: "unfinished", 11: "missed"}
    # The next day has no roster: nothing is missed.
    assert set((await _statuses(api, night, day=TOMORROW)).values()) == {"not_planned"}


async def test_a_finished_round_does_not_hide_one_left_open(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    clock(_at(TODAY, time(9, 0)))
    ids = await _roster(api, accounts)
    day = await _pattern_id(api)
    first = (await _scan(api, ids["maria"])).json()["id"]
    await _done(api, ids["maria"], first)
    clock(_at(TODAY, time(11, 0)))
    second = (await _scan(api, ids["maria"])).json()["id"]
    assert second != first
    assert (await _area(api, day, 10))["status"] == "under_way"
    clock(_at(TODAY, time(14, 31)))
    body = (await _view(api, day)).json()
    assert body["areas"][0]["status"] == "unfinished"
    assert (body["counts"]["unfinished"], body["counts"]["done"]) == (1, 0)
    # Marked done late: every round is finished.
    await _done(api, ids["maria"], second)
    body = (await _view(api, day)).json()
    assert body["areas"][0]["status"] == "done"
    assert (body["counts"]["unfinished"], body["counts"]["done"]) == (0, 1)


async def test_an_area_without_a_plan_is_never_missed(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    await _roster(api, accounts)
    day = await _pattern_id(api)
    clock(_at(TODAY, time(20, 0)))
    body = (await _view(api, day, day=TODAY - timedelta(days=1))).json()
    assert (body["counts"]["missed"], body["counts"]["notPlanned"]) == (0, 2)


async def _with_evening_shift(
    api: Api,
    ids: dict[str, UUID],
    starts: str = "14:00",
    ends: str = "22:00",
    day: date = TODAY,
) -> int:
    """Maria also works the same zone from 14:00 to 22:00, or as given."""
    async with api(*MANAGER) as client:
        board = (
            await client.get(
                f"{BASE}/shifts",
                params={"site": "GND", "from": str(TODAY), "to": str(TODAY)},
            )
        ).json()
        zone = next(z for z in board["zones"] if z["areaIds"] == [10, 11])
        evening = await client.post(
            f"{BASE}/shift-patterns",
            json={
                "siteId": 1,
                "name": "Evening",
                "startsAt": starts,
                "endsAt": ends,
            },
        )
        done = await client.post(
            f"{BASE}/shift-assignments",
            json={
                "workDate": str(day),
                "shiftPatternId": evening.json()["id"],
                "staffId": str(ids["maria-staff"]),
                "zoneId": zone["id"],
            },
        )
    assert done.status_code == 201, done.text
    return evening.json()["id"]


async def test_a_scan_sent_late_counts_for_the_shift_it_was_made_on(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    ids = await _roster(api, accounts)
    day = await _pattern_id(api)
    evening = await _with_evening_shift(api, ids)
    clock(_at(TODAY, time(14, 40)))
    assert (await _statuses(api, day))[10] == "unknown"
    sent = await _scan(
        api,
        ids["maria"],
        scannedAt=_at(TODAY, time(13, 0)).isoformat(),
        idempotencyKey="late-scan-1",
    )
    assert sent.status_code == 201, sent.text
    row = (await _view(api, day)).json()["areas"][0]
    assert (row["status"], row["sentLater"]) == ("unfinished", True)
    assert (await _statuses(api, evening))[10] == "unknown"
    await _done(api, ids["maria"], sent.json()["id"])
    assert (await _statuses(api, day))[10] == "done"


async def test_a_late_scan_is_refused_outside_its_shift_or_when_too_old(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    ids = await _roster(api, accounts)
    clock(_at(TODAY, time(16, 0)))
    for scanned, expected in (
        (None, 403),
        (_at(TODAY, time(5, 0)).isoformat(), 403),
        (_at(TODAY, time(3, 0)).isoformat(), 422),
        (f"{TODAY}T13:00:00", 422),
        # A phone clock ahead of the server is not believed.
        (_at(TODAY, time(20, 0)).isoformat(), 403),
    ):
        sent = await _scan(api, ids["maria"], scannedAt=scanned)
        assert sent.status_code == expected, (scanned, sent.text)
    # Another cleaner cannot use a time to reach an area off their own shifts.
    other = await _scan(api, ids["sam"], scannedAt=_at(TODAY, time(13, 0)).isoformat())
    assert other.status_code == 403


async def test_a_scan_that_waited_a_minute_counts_for_the_shift_it_was_made_on(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    ids = await _roster(api, accounts)  # 06:00 to 14:00, open from 05:45 to 14:30
    day = await _pattern_id(api)
    evening = await _with_evening_shift(api, ids)  # opens at 13:45
    clock(_at(TODAY, time(13, 46)))
    recent = await _scan(
        api, ids["maria"], scannedAt=_at(TODAY, time(13, 44)).isoformat()
    )
    assert recent.status_code == 201, recent.text
    row = await _area(api, day, 10)
    # Two minutes is not worth a "sent late".
    assert [visit["scannedAt"] for visit in row["visits"]] == [None]
    assert (await _area(api, evening, 10))["visits"] == []


async def _shift_of(api: Api, ids: dict[str, UUID], at: datetime) -> tuple[str, str]:
    """The date and name of the shift a new scan made at ``at`` counts for."""
    sent = await _scan(api, ids["maria"], scannedAt=at.isoformat())
    assert sent.status_code == 201, sent.text
    await _done(api, ids["maria"], sent.json()["id"])
    async with api(*WORK, user_id=ids["maria"]) as client:
        shifts = await client.get(
            f"{BASE}/me/shift-assignments",
            params={"from": str(TODAY), "to": str(TOMORROW)},
        )
    return next(
        (shift["workDate"], shift["shiftName"])
        for shift in shifts.json()
        if shift["id"] == sent.json()["shiftAssignmentId"]
    )


async def test_where_two_shifts_overlap_the_one_whose_hours_hold_the_scan_counts(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    ids = await _roster(api, accounts)  # 06:00 to 14:00
    await _with_evening_shift(api, ids, starts="14:10")
    clock(_at(TODAY, time(15, 0)))
    for at, name in (
        (time(13, 59), "Day"),
        (time(14, 4), "Day"),  # nearer to the end of the day shift
        (time(14, 5), "Evening"),  # as near to both: the one to come
        (time(14, 6), "Evening"),
        (time(14, 20), "Evening"),
    ):
        assert await _shift_of(api, ids, _at(TODAY, at)) == (str(TODAY), name), at


async def test_a_scan_just_before_a_midnight_shift_counts_for_it(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    ids = await _roster(api, accounts)
    await _with_evening_shift(api, ids, starts="00:00", ends="06:00", day=TOMORROW)
    expected = (str(TOMORROW), "Evening")
    # Sent at once, then sent after midnight.
    clock(_at(TODAY, time(23, 50)))
    assert await _shift_of(api, ids, _at(TODAY, time(23, 50))) == expected
    clock(_at(TOMORROW, time(0, 5)))
    assert await _shift_of(api, ids, _at(TODAY, time(23, 50))) == expected


async def test_a_slow_phone_clock_does_not_refuse_a_scan_of_the_last_minutes(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    ids = await _roster(api, accounts)
    clock(_at(TODAY, time(5, 46)))
    sent = await _scan(api, ids["maria"], scannedAt=_at(TODAY, time(5, 43)).isoformat())
    assert sent.status_code == 201, sent.text


async def test_a_report_too_old_to_send_says_nothing_about_the_area(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    ids = await _roster(api, accounts)
    clock(_at(TODAY, time(9, 0)))
    old = (_at(TODAY, time(9, 0)) - timedelta(hours=13)).isoformat()
    async with api(*WORK, user_id=ids["maria"]) as client:
        refused = [
            await client.post(
                f"{BASE}/me/problems",
                json={"areaId": area, "category": "spill", "scannedAt": old},
            )
            for area in (10, 20, 999999)
        ]
    assert [response.status_code for response in refused] == [422, 422, 422]
    assert len({response.json()["detail"] for response in refused}) == 1


@pytest.mark.parametrize("work", ["clock-in", "visit", "report"])
async def test_a_shift_cannot_move_once_work_on_it_has_begun(
    api: Api, accounts: Accounts, clock: Clock, work: str
) -> None:
    clock(_at(TODAY, time(9, 0)))
    ids = await _roster(api, accounts)
    async with api(*MANAGER) as client:
        board = (
            await client.get(
                f"{BASE}/shifts",
                params={"site": "GND", "from": str(TODAY), "to": str(TODAY)},
            )
        ).json()
        other = await client.post(
            f"{BASE}/shift-patterns",
            json={
                "siteId": 1,
                "name": "Evening",
                "startsAt": "14:00",
                "endsAt": "22:00",
            },
        )
    shift = next(
        a for a in board["assignments"] if a["staffId"] == str(ids["maria-staff"])
    )
    url = f"{BASE}/shift-assignments/{shift['id']}"
    same = {
        "shiftPatternId": shift["shiftPatternId"],
        "zoneId": shift["zoneId"],
        "status": "scheduled",
    }
    moved = {**same, "shiftPatternId": other.json()["id"]}
    async with api(*MANAGER) as client:
        # Free to move, and to move back, until somebody works on it.
        for revision, body in ((1, moved), (2, same)):
            ok = await client.patch(url, json={**body, "expectedRevision": revision})
            assert ok.status_code == 200, ok.text
    async with api(*WORK, user_id=ids["maria"]) as client:
        begun = {
            "clock-in": lambda: client.post(
                f"{BASE}/me/shift-assignments/{shift['id']}/clock-in", json={}
            ),
            "visit": lambda: client.post(
                f"{BASE}/me/visits", json={"qrToken": qr.sign_area("GND-A0010")}
            ),
            "report": lambda: client.post(
                f"{BASE}/me/problems", json={"areaId": 10, "category": "spill"}
            ),
        }
        assert (await begun[work]()).status_code == 201
    async with api(*MANAGER) as client:
        refused = await client.patch(url, json={**moved, "expectedRevision": 3})
        assert refused.status_code == 409, refused.text
        assert "has begun" in refused.json()["detail"]
        # The rest of it can still change.
        noted = await client.patch(
            url, json={**same, "note": "Bring the ladder", "expectedRevision": 3}
        )
    assert noted.status_code == 200, noted.text


async def test_a_scan_made_as_the_grace_ended_is_kept(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    ids = await _roster(api, accounts)  # 06:00 to 14:00, grace to 14:30
    clock(_at(TODAY, time(14, 32)))
    # Made after the grace too: neither time finds a shift.
    after = await _scan(
        api, ids["maria"], scannedAt=_at(TODAY, time(14, 31)).isoformat()
    )
    assert after.status_code == 403
    in_time = _at(TODAY, time(14, 29)).isoformat()
    other = await _scan(api, ids["sam"], scannedAt=in_time)
    assert other.status_code == 403
    sent = await _scan(api, ids["maria"], scannedAt=in_time)
    assert sent.status_code == 201, sent.text
    async with api(*WORK, user_id=ids["maria"]) as client:
        report = await client.post(
            f"{BASE}/me/problems",
            json={
                "areaId": 10,
                "category": "spill",
                "description": "Wet floor",
                "scannedAt": in_time,
            },
        )
    assert report.status_code == 201, report.text


async def test_a_cleaner_reads_when_each_planned_area_is_due(
    api: Api, accounts: Accounts, clock: Clock, fresh_weather_engine: Engine
) -> None:
    clock(_at(TODAY, time(9, 0)))
    ids = await _roster(api, accounts)
    with fresh_weather_engine.begin() as connection:
        connection.execute(
            text("UPDATE area_tasks SET active = false WHERE area_id IN (10, 11)")
        )
        connection.execute(
            text(
                "UPDATE area_tasks SET active = true, freq_count = 1,"
                " freq_period_value = 120, freq_period_unit = 'minute' WHERE id = "
                "(SELECT id FROM area_tasks WHERE area_id = 10 LIMIT 1)"
            )
        )

    async def due() -> dict[int, str | None]:
        async with api(*WORK, user_id=ids["maria"]) as client:
            shifts = (await client.get(f"{BASE}/me/shift-assignments")).json()
        return {area["id"]: area["dueAt"] for area in shifts[0]["areas"]}

    before = await due()
    visit = (await _scan(api, ids["maria"])).json()["id"]
    await _done(api, ids["maria"], visit)
    _stamp(fresh_weather_engine, visit, _at(TODAY, time(9, 0)))
    after = await due()
    assert before[11] is None
    assert after[11] is None
    assert datetime.fromisoformat(before[10] or "") == _at(TODAY, time(8, 0))
    assert datetime.fromisoformat(after[10] or "") == _at(TODAY, time(11, 0))


async def test_each_area_lists_the_shifts_visits_with_photo_counts(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    clock(_at(TODAY, time(9, 0)))
    ids = await _roster(api, accounts)
    day = await _pattern_id(api)
    visit = (await _scan(api, ids["maria"])).json()["id"]
    (made,) = (await _area(api, day, 10))["visits"]
    assert made["visitId"] == visit
    assert made["name"] == "Maria Joseph"
    assert made["photos"] == 0
    assert made["completedAt"] is None
    assert made["scannedAt"] is None
    assert (await _area(api, day, 11))["visits"] == []
