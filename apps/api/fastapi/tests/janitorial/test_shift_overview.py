"""The supervisor's shift overview, and visits a phone sends late (#2893)."""

from collections.abc import Callable
from datetime import datetime, time, timedelta
from typing import Any
from uuid import UUID

import httpx
import pytest

from src.janitorial.shifts import overview
from src.janitorial.work import qr

from .test_cleaner_api import TODAY, WORK, _at, _roster
from .test_portal_api import BASE, MANAGER, SUPERVISOR, Accounts

Clock = Callable[[datetime], None]
Api = Callable[..., httpx.AsyncClient]

pytestmark = pytest.mark.usefixtures("clock")
TOMORROW = TODAY + timedelta(days=1)


@pytest.fixture(autouse=True)
def names(monkeypatch: pytest.MonkeyPatch, accounts: Accounts) -> None:
    monkeypatch.setattr(overview, "auth_service", accounts)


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


async def test_a_supervisor_sees_each_areas_state_who_and_open_problems(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    clock(_at(TODAY, time(9, 0)))
    ids = await _roster(api, accounts)
    day = await _pattern_id(api)
    visit = (await _scan(api, ids["maria"])).json()["id"]
    await _done(api, ids["maria"], visit)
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
    assert body["counts"] == {
        "done": 1,
        "underWay": 0,
        "unfinished": 0,
        "due": 1,
        "late": 0,
        "missed": 0,
        "notPlanned": 0,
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
    assert own.json()["counts"]["due"] == 2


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


async def test_late_from_half_way_and_missed_once_the_window_closes(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    await _roster(api, accounts)
    day = await _pattern_id(api)
    for at, expected in (
        (time(9, 59), "due"),
        (time(10, 0), "late"),
        (time(14, 30), "late"),
        (time(14, 31), "missed"),
    ):
        clock(_at(TODAY, at))
        assert (await _statuses(api, day))[11] == expected, at


async def test_a_night_shift_keeps_its_date_across_midnight(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    clock(_at(TODAY, time(23, 0)))
    ids = await _roster(api, accounts, starts="22:00", ends="06:00")
    night = await _pattern_id(api)
    assert (await _scan(api, ids["maria"])).status_code == 201
    clock(_at(TOMORROW, time(1, 59)))
    assert await _statuses(api, night) == {10: "under_way", 11: "due"}
    clock(_at(TOMORROW, time(2, 0)))
    assert (await _statuses(api, night))[11] == "late"
    clock(_at(TOMORROW, time(6, 31)))
    assert await _statuses(api, night) == {10: "unfinished", 11: "missed"}
    # The next day has no roster: nothing is missed.
    assert set((await _statuses(api, night, day=TOMORROW)).values()) == {"not_planned"}


async def test_an_area_without_a_plan_is_never_missed(
    api: Api, accounts: Accounts, clock: Clock
) -> None:
    await _roster(api, accounts)
    day = await _pattern_id(api)
    clock(_at(TODAY, time(20, 0)))
    body = (await _view(api, day, day=TODAY - timedelta(days=1))).json()
    assert (body["counts"]["missed"], body["counts"]["notPlanned"]) == (0, 2)


async def _with_evening_shift(api: Api, ids: dict[str, UUID]) -> int:
    """Maria also works the same zone from 14:00 to 22:00."""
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
                "startsAt": "14:00",
                "endsAt": "22:00",
            },
        )
        done = await client.post(
            f"{BASE}/shift-assignments",
            json={
                "workDate": str(TODAY),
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
    assert (await _statuses(api, day))[10] == "missed"
    sent = await _scan(
        api,
        ids["maria"],
        scannedAt=_at(TODAY, time(13, 0)).isoformat(),
        idempotencyKey="late-scan-1",
    )
    assert sent.status_code == 201, sent.text
    row = (await _view(api, day)).json()["areas"][0]
    assert (row["status"], row["sentLater"]) == ("unfinished", True)
    assert (await _statuses(api, evening))[10] == "due"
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
