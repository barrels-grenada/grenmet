"""What somebody with one building sees and changes: only what belongs to it."""

from collections.abc import Callable
from typing import Any
from uuid import UUID

import httpx
import pytest

from tests.janitorial.test_portal_api import (
    BASE,
    MANAGER,
    SUPERVISOR,
    Accounts,
    accounts,
    api,
)

__all__ = ["accounts", "api"]

Api = Callable[..., httpx.AsyncClient]
VIEWER = ("janitorial.view",)
DAY = "2026-10-05"
WEEK = {"from": DAY, "to": DAY}


class Made:
    """Terminal (1) and Tower (2) at GND, and what stands at the other site."""

    def __init__(self) -> None:
        self.ids: dict[str, Any] = {}
        self.sam: UUID


async def _post(client: httpx.AsyncClient, path: str, body: dict[str, Any]) -> Any:
    answer = await client.post(f"{BASE}/{path}", json=body)
    assert answer.status_code == 201, answer.text
    return answer.json()


@pytest.fixture
async def made(api: Api, accounts: Accounts) -> Made:
    made = Made()
    made.sam = accounts.add("sam@example.com", "Sam", "Scoped").id
    async with api(*MANAGER) as client:
        hall = await _post(client, "buildings", {"siteId": 2, "name": "Hall"})
        room = await _post(
            client, "areas", {"buildingId": hall["id"], "name": "Waiting room"}
        )
        for name in ("CleanCo", "FarCo", "NewCo"):
            company = await _post(client, "contractors", {"name": name})
            made.ids[name] = company["id"]
        people = {
            "Tess": "CleanCo",
            "Tom": "CleanCo",
            "Fay": "FarCo",
            "Nina": "NewCo",
        }
        for number, (name, company_name) in enumerate(people.items()):
            accounts.add(f"{name}@example.com", name, "Cleaner")
            person = await _post(
                client,
                "staff",
                {
                    "email": f"{name}@example.com",
                    "contractorId": made.ids[company_name],
                    "badgeNo": f"C-{number}",
                },
            )
            made.ids[name] = person["id"]
        # NewCo is linked to no site yet.
        for company_name, site in (("CleanCo", 1), ("FarCo", 2)):
            linked = await client.put(
                f"{BASE}/sites/{site}/contractors/{made.ids[company_name]}",
                json={"startsOn": "2026-01-01"},
            )
            assert linked.status_code == 200, linked.text
        zones = {
            "terminal": (1, [10]),
            "tower": (1, [20]),
            "hall": (2, [room["id"]]),
            "empty": (2, []),
        }
        for name, (site, areas) in zones.items():
            zone = await _post(
                client, "zones", {"siteId": site, "name": name, "areaIds": areas}
            )
            made.ids[name] = zone["id"]
        for name, site in (("near", 1), ("far", 2)):
            pattern = await _post(
                client,
                "shift-patterns",
                {
                    "siteId": site,
                    "name": name,
                    "startsAt": "06:00",
                    "endsAt": "14:00",
                },
            )
            made.ids[name] = pattern["id"]
        for name, zone_name, shift in (
            ("Tess", "terminal", "near"),
            ("Tom", "tower", "near"),
            ("Fay", "hall", "far"),
        ):
            await _post(
                client, "shift-assignments", _shift(made, name, zone_name, shift)
            )
        await _post(client, "grants", {"email": "sam@example.com", "buildingIds": [1]})
    return made


def _shift(made: Made, person: str, zone: str, shift: str) -> dict[str, Any]:
    return {
        "workDate": DAY,
        "shiftPatternId": made.ids[shift],
        "staffId": made.ids[person],
        "zoneId": made.ids[zone],
    }


def _names(listing: dict[str, Any]) -> tuple[list[str], list[str]]:
    return (
        [row["name"] for row in listing["contractors"]],
        [row["name"].split()[0] for row in listing["staff"]],
    )


async def test_a_viewer_gets_the_people_of_their_building_by_name_only(
    api: Api, made: Made
) -> None:
    async with api(*VIEWER, user_id=made.sam) as client:
        listing = (await client.get(f"{BASE}/staff")).json()
    assert _names(listing) == (["CleanCo"], ["Tess"])
    assert (listing["staff"][0]["email"], listing["staff"][0]["badgeNo"]) == (
        None,
        None,
    )


@pytest.mark.usefixtures("made")
async def test_a_viewer_without_a_building_gets_nobody(api: Api) -> None:
    async with api(*VIEWER) as client:
        listing = (await client.get(f"{BASE}/staff")).json()
    assert listing == {"contractors": [], "staff": []}


async def test_who_plans_shifts_gets_the_people_of_their_site_by_name(
    api: Api, made: Made
) -> None:
    async with api(*SUPERVISOR, user_id=made.sam) as client:
        listing = (await client.get(f"{BASE}/staff")).json()
    assert _names(listing) == (["CleanCo", "NewCo"], ["Nina", "Tess", "Tom"])
    assert {(row["email"], row["badgeNo"]) for row in listing["staff"]} == {
        (None, None)
    }


@pytest.mark.usefixtures("made")
@pytest.mark.parametrize("keys", [MANAGER, (*VIEWER, "janitorial.staff.manage")])
async def test_who_manages_staff_gets_everybody_in_full(
    api: Api, keys: tuple[str, ...]
) -> None:
    async with api(*keys) as client:
        listing = (await client.get(f"{BASE}/staff")).json()
    assert _names(listing) == (
        ["CleanCo", "FarCo", "NewCo"],
        ["Fay", "Nina", "Tess", "Tom"],
    )
    assert all(row["email"] and row["badgeNo"] for row in listing["staff"])


async def test_shift_times_change_only_at_an_own_site(api: Api, made: Made) -> None:
    later = {
        "name": "Later",
        "startsAt": "07:00",
        "endsAt": "15:00",
        "active": True,
        "expectedRevision": 1,
    }
    new = {"name": "New", "startsAt": "08:00", "endsAt": "16:00"}
    url = f"{BASE}/shift-patterns"
    async with api(*SUPERVISOR, user_id=made.sam) as client:
        far = await client.patch(f"{url}/{made.ids['far']}", json=later)
        far_new = await client.post(url, json={**new, "siteId": 2})
        near = await client.patch(f"{url}/{made.ids['near']}", json=later)
        near_new = await client.post(url, json={**new, "siteId": 1})
        boards = [
            (await client.get(f"{BASE}/shifts", params={"site": site, **WEEK})).json()
            for site in ("GND", "CRU")
        ]
    assert (far.status_code, far_new.status_code) == (403, 403)
    assert (near.status_code, near_new.status_code) == (200, 201)
    assert [row["name"] for row in boards[0]["patterns"]] == ["Later", "New"]
    assert boards[1] == {"patterns": [], "zones": [], "assignments": []}
    async with api(*MANAGER) as client:
        board = (
            await client.get(f"{BASE}/shifts", params={"site": "CRU", **WEEK})
        ).json()
    assert [(row["name"], row["startsAt"]) for row in board["patterns"]] == [
        ("far", "06:00")
    ]


async def test_an_empty_zone_belongs_to_its_site(api: Api, made: Made) -> None:
    taken = {"name": "Taken", "areaIds": [], "active": True, "expectedRevision": 1}
    async with api(*SUPERVISOR, user_id=made.sam) as client:
        changed = await client.patch(f"{BASE}/zones/{made.ids['empty']}", json=taken)
        added = await client.post(
            f"{BASE}/zones", json={"siteId": 2, "name": "Mine", "areaIds": []}
        )
        rostered = await client.post(
            f"{BASE}/shift-assignments", json=_shift(made, "Nina", "empty", "far")
        )
        own = await client.post(
            f"{BASE}/zones", json={"siteId": 1, "name": "Mine", "areaIds": []}
        )
    assert [a.status_code for a in (changed, added, rostered, own)] == [
        403,
        403,
        403,
        201,
    ]


async def test_only_people_of_the_site_are_rostered(api: Api, made: Made) -> None:
    async with api(*SUPERVISOR, user_id=made.sam) as client:
        answers = [
            await client.post(
                f"{BASE}/shift-assignments", json=_shift(made, who, "terminal", "near")
            )
            for who in ("Fay", "Nina")
        ]
    assert [answer.status_code for answer in answers] == [404, 201]


async def test_a_cancelled_shift_does_not_move_to_another_building(
    api: Api, made: Made
) -> None:
    async with api(*SUPERVISOR, user_id=made.sam) as client:
        made_now = await _post(
            client, "shift-assignments", _shift(made, "Nina", "terminal", "near")
        )
        moved = await client.patch(
            f"{BASE}/shift-assignments/{made_now['id']}",
            json={
                "shiftPatternId": made.ids["near"],
                "zoneId": made.ids["tower"],
                "status": "cancelled",
                "expectedRevision": 1,
            },
        )
    assert moved.status_code == 403


@pytest.mark.parametrize("status", ["scheduled", "cancelled"])
async def test_an_old_shift_keeps_the_name_but_allows_no_new_one(
    api: Api, made: Made, status: str
) -> None:
    shift = {
        "shiftPatternId": made.ids["near"],
        "zoneId": made.ids["terminal"],
        "expectedRevision": 1,
    }
    url = f"{BASE}/shift-assignments"
    async with api(*MANAGER) as client:
        old = await _post(
            client, "shift-assignments", _shift(made, "Fay", "terminal", "near")
        )
        if status == "cancelled":
            await client.patch(
                f"{url}/{old['id']}", json={**shift, "status": "cancelled"}
            )
            shift["expectedRevision"] = 2
    async with api(*SUPERVISOR, user_id=made.sam) as client:
        listing = (await client.get(f"{BASE}/staff")).json()
        new = await client.post(
            url,
            json={**_shift(made, "Fay", "terminal", "near"), "workDate": "2026-10-06"},
        )
        if status == "scheduled":
            changed = await client.patch(
                f"{url}/{old['id']}", json={**shift, "status": "cancelled"}
            )
            shift["expectedRevision"] = 2
            assert changed.status_code == 200
        back = await client.patch(
            f"{url}/{old['id']}", json={**shift, "status": "scheduled"}
        )
    may = {row["name"].split()[0]: row["canRoster"] for row in listing["staff"]}
    assert may == {"Fay": False, "Nina": True, "Tess": True, "Tom": True}
    assert (new.status_code, back.status_code) == (404, 404)


async def test_the_specification_covers_the_own_buildings(api: Api, made: Made) -> None:
    async with api("janitorial.work") as client:
        refused = await client.get(f"{BASE}/spec")
    async with api(*VIEWER, user_id=made.sam) as client:
        own = await client.get(f"{BASE}/spec")
    assert refused.status_code == 403
    assert [row["name"] for row in own.json()] == ["Terminal"]
