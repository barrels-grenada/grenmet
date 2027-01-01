"""Cleaner endpoints: own shifts, signed-QR area visits, tenant and own-record isolation."""

from collections.abc import Callable
from datetime import UTC, date, datetime, time, timedelta
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine

from src.janitorial.work import qr
from src.janitorial.work import service as work_service
from src.main import app

from .test_portal_api import BASE, MANAGER, Accounts

pytestmark = pytest.mark.usefixtures("clock")

TODAY = datetime.now(ZoneInfo("America/Grenada")).date()
WORK = ("janitorial.work",)


def _at(day: date, clock: time) -> datetime:
    return datetime.combine(day, clock, tzinfo=ZoneInfo("America/Grenada"))


def _assert_server_time(stamp: str) -> None:
    # Stamps are the server's own UTC clock, whose year is not always Grenada's.
    age = datetime.now(UTC) - datetime.fromisoformat(stamp)
    assert abs(age) < timedelta(minutes=5)


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Callable[[datetime], None]:
    """Fix the server's Grenada clock; defaults to 10:00 today."""

    def set_now(moment: datetime) -> None:
        monkeypatch.setattr(work_service, "_now", lambda: moment)

    set_now(_at(TODAY, time(10, 0)))
    return set_now


async def _roster(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    starts: str = "06:00",
    ends: str = "14:00",
    work_date: date = TODAY,
) -> dict[str, UUID]:
    """Two contractor cleaners in different zones, one shift each today."""
    maria = accounts.add("maria@cleanco.example.com", "Maria", "Joseph")
    other = accounts.add("sam@othercleaners.example.com", "Sam", "Roberts")
    async with api(*MANAGER) as client:
        ids: dict[str, UUID] = {"maria": maria.id, "sam": other.id}
        night = (
            await client.post(
                f"{BASE}/shift-patterns",
                json={
                    "siteId": 1,
                    "name": "Day",
                    "startsAt": starts,
                    "endsAt": ends,
                },
            )
        ).json()
        for person, company, zone_name, areas in (
            ("maria", "CleanCo", "Terminal restrooms", [10, 11]),
            ("sam", "Other Cleaners", "Tower", [20]),
        ):
            contractor = await client.post(
                f"{BASE}/contractors", json={"name": company}
            )
            email = f"{person}@{'cleanco' if person == 'maria' else 'othercleaners'}.example.com"
            staff = await client.post(
                f"{BASE}/staff",
                json={"email": email, "contractorId": contractor.json()["id"]},
            )
            zone = await client.post(
                f"{BASE}/zones",
                json={"siteId": 1, "name": zone_name, "areaIds": areas},
            )
            await client.post(
                f"{BASE}/shift-assignments",
                json={
                    "workDate": work_date.isoformat(),
                    "shiftPatternId": night["id"],
                    "staffId": staff.json()["id"],
                    "zoneId": zone.json()["id"],
                },
            )
            ids[f"{person}-staff"] = UUID(staff.json()["id"])
    return ids


def _code(area_id: int) -> str:
    return qr.sign_area(f"GND-A{area_id:04d}")


async def _area_code(api: Callable[..., httpx.AsyncClient], area_id: int) -> str:
    async with api(*MANAGER) as client:
        found = await client.get(f"{BASE}/areas/{area_id}/qr")
    assert found.status_code == 200, found.text
    return found.json()["token"]


async def test_a_cleaner_sees_only_their_own_shifts(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    async with api(*WORK, user_id=ids["maria"]) as client:
        mine = (await client.get(f"{BASE}/me/shift-assignments")).json()
    async with api(*WORK, user_id=ids["sam"]) as client:
        theirs = (await client.get(f"{BASE}/me/shift-assignments")).json()
    assert [row["zoneName"] for row in mine] == ["Terminal restrooms"]
    assert sorted(area["id"] for area in mine[0]["areas"]) == [10, 11]
    assert mine[0]["shiftName"] == "Day"
    assert [row["zoneName"] for row in theirs] == ["Tower"]


async def test_cancelled_shifts_are_not_listed(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    async with api(*MANAGER) as client:
        board = (
            await client.get(
                f"{BASE}/shifts",
                params={
                    "site": "GND",
                    "from": TODAY.isoformat(),
                    "to": TODAY.isoformat(),
                },
            )
        ).json()
        row = next(
            a for a in board["assignments"] if a["staffId"] == str(ids["maria-staff"])
        )
        await client.patch(
            f"{BASE}/shift-assignments/{row['id']}",
            json={
                "shiftPatternId": row["shiftPatternId"],
                "zoneId": row["zoneId"],
                "status": "cancelled",
                "expectedRevision": row["revision"],
            },
        )
    async with api(*WORK, user_id=ids["maria"]) as client:
        assert (await client.get(f"{BASE}/me/shift-assignments")).json() == []


async def test_shift_range_is_bounded(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    async with api(*WORK, user_id=ids["maria"]) as client:
        wide = await client.get(
            f"{BASE}/me/shift-assignments",
            params={
                "from": TODAY.isoformat(),
                "to": (TODAY + timedelta(days=90)).isoformat(),
            },
        )
    assert wide.status_code == 422


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "me/shift-assignments"),
        ("GET", "me/visits"),
        ("POST", "me/visits"),
        ("POST", f"me/visits/{UUID(int=1)}/complete"),
    ],
)
async def test_cleaner_routes_need_the_work_key_and_a_staff_record(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    method: str,
    path: str,
) -> None:
    ids = await _roster(api, accounts)
    body = (
        {"json": {"qrToken": "x"}} if method == "POST" and path == "me/visits" else {}
    )
    # Everything except the work key: refused.
    async with api("janitorial.view", *MANAGER[1:], user_id=ids["maria"]) as client:
        assert (
            await client.request(method, f"{BASE}/{path}", **body)
        ).status_code == 403
    # The key without being cleaning staff: refused.
    async with api(*WORK) as client:
        assert (
            await client.request(method, f"{BASE}/{path}", **body)
        ).status_code == 403


async def test_signed_out_callers_are_refused() -> None:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        for path in ("me/shift-assignments", "me/visits"):
            assert (await client.get(f"{BASE}/{path}")).status_code == 401, path
        clock_in = await client.post(
            f"{BASE}/me/shift-assignments/{uuid4()}/clock-in", json={}
        )
        assert clock_in.status_code == 401


async def test_scanning_a_signed_code_records_a_visit_with_server_time(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    token = await _area_code(api, 10)
    async with api(*WORK, user_id=ids["maria"]) as client:
        started = await client.post(
            f"{BASE}/me/visits",
            json={"qrToken": token, "startedAt": "2001-01-01T00:00:00Z"},
        )
        visit = started.json()
        done = await client.post(f"{BASE}/me/visits/{visit['id']}/complete")
        again = await client.post(f"{BASE}/me/visits/{visit['id']}/complete")
        listed = (await client.get(f"{BASE}/me/visits")).json()
    assert started.status_code == 201
    assert visit["areaId"] == 10
    assert visit["completedAt"] is None
    _assert_server_time(visit["startedAt"])
    assert done.status_code == 200
    assert done.json()["completedAt"] is not None
    assert again.json()["completedAt"] == done.json()["completedAt"]
    assert [row["id"] for row in listed] == [visit["id"]]


async def test_a_start_retried_with_the_same_key_returns_the_first_visit(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    token = await _area_code(api, 10)
    other = await _area_code(api, 11)
    body = {"qrToken": token, "idempotencyKey": "outbox-visit-0001"}
    async with api(*WORK, user_id=ids["maria"]) as client:
        first = await client.post(f"{BASE}/me/visits", json=body)
        done = await client.post(f"{BASE}/me/visits/{first.json()['id']}/complete")
        again = await client.post(f"{BASE}/me/visits", json=body)
        wrong = await client.post(f"{BASE}/me/visits", json={**body, "qrToken": other})
        listed = (await client.get(f"{BASE}/me/visits")).json()
    assert first.status_code == again.status_code == 201, again.text
    assert again.json()["id"] == first.json()["id"]
    assert done.status_code == 200
    assert wrong.status_code == 409
    assert len(listed) == 1  # no second visit, even after the first was finished


async def test_an_unfinished_visit_stays_listed_after_midnight(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    clock: Callable[[datetime], None],
) -> None:
    ids = await _roster(api, accounts)
    token = await _area_code(api, 10)
    async with api(*WORK, user_id=ids["maria"]) as client:
        started = (
            await client.post(f"{BASE}/me/visits", json={"qrToken": token})
        ).json()
        clock(_at(TODAY + timedelta(days=1), time(0, 30)))
        listed = (await client.get(f"{BASE}/me/visits")).json()
        done = await client.post(f"{BASE}/me/visits/{started['id']}/complete")
        after = (await client.get(f"{BASE}/me/visits")).json()
    assert [row["id"] for row in listed] == [started["id"]]
    assert done.status_code == 200
    # Finished after midnight, it is still listed so the overnight shift shows Done.
    assert [row["id"] for row in after] == [started["id"]]
    assert after[0]["completedAt"] is not None


async def test_a_second_open_visit_at_the_same_area_conflicts(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    token = await _area_code(api, 10)
    async with api(*WORK, user_id=ids["maria"]) as client:
        first = await client.post(f"{BASE}/me/visits", json={"qrToken": token})
        second = await client.post(f"{BASE}/me/visits", json={"qrToken": token})
    assert first.status_code == 201
    assert second.status_code == 409


async def test_a_tampered_or_unsigned_code_is_refused(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    good = await _area_code(api, 10)
    version, code, signature = good.split(".")
    other_area = _code(11).split(".")[1]
    bad = [
        code,  # bare printed code, no signature
        f"{code}.{signature}",  # no key id
        f"{version}.{other_area}.{signature}",  # signature moved to another area
        f"{version}.{code}.{'0' * len(signature)}",
        f"{version}.{code}.{signature[:-1]}",
        f"v2.{code}.{signature}",  # unknown key version
        f"v0.{code}.{signature}",
        "",
        "not-a-code",
    ]
    async with api(*WORK, user_id=ids["maria"]) as client:
        for token in bad:
            sent = await client.post(f"{BASE}/me/visits", json={"qrToken": token})
            assert sent.status_code == 422, token
        assert (await client.get(f"{BASE}/me/visits")).json() == []


async def test_an_area_outside_my_shifts_is_refused(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    tower = await _area_code(api, 20)  # Sam's zone, other contractor
    unrostered = await _area_code(api, 11)
    async with api(*WORK, user_id=ids["sam"]) as client:
        refused = await client.post(f"{BASE}/me/visits", json={"qrToken": unrostered})
        allowed = await client.post(f"{BASE}/me/visits", json={"qrToken": tower})
    async with api(*WORK, user_id=ids["maria"]) as client:
        cross = await client.post(f"{BASE}/me/visits", json={"qrToken": tower})
    assert allowed.status_code == 201
    assert refused.status_code == 403
    assert cross.status_code == 403


async def test_visits_belong_to_their_cleaner(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    token = await _area_code(api, 10)
    async with api(*WORK, user_id=ids["maria"]) as client:
        visit = (await client.post(f"{BASE}/me/visits", json={"qrToken": token})).json()
    async with api(*WORK, user_id=ids["sam"]) as client:
        steal = await client.post(f"{BASE}/me/visits/{visit['id']}/complete")
        listed = (await client.get(f"{BASE}/me/visits")).json()
    async with api(*WORK, user_id=ids["maria"]) as client:
        mine = (await client.get(f"{BASE}/me/visits")).json()
    assert steal.status_code == 404
    assert listed == []
    assert [row["id"] for row in mine] == [visit["id"]]


async def test_an_inactive_cleaner_cannot_record_visits(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    token = await _area_code(api, 10)
    async with api(*MANAGER) as client:
        staff = (await client.get(f"{BASE}/staff")).json()
        row = next(s for s in staff["staff"] if s["userId"] == str(ids["maria"]))
        await client.patch(
            f"{BASE}/staff/{row['id']}",
            json={
                "contractorId": row["contractorId"],
                "role": row["role"],
                "badgeNo": row["badgeNo"],
                "active": False,
                "expectedRevision": row["revision"],
            },
        )
    async with api(*WORK, user_id=ids["maria"]) as client:
        assert (await client.get(f"{BASE}/me/shift-assignments")).status_code == 403
        sent = await client.post(f"{BASE}/me/visits", json={"qrToken": token})
        clocked = await client.post(
            _clock_path(str(uuid4())), json={"deviceTime": None}
        )
    assert sent.status_code == 403
    assert clocked.status_code == 403


async def test_qr_codes_are_issued_only_for_areas_in_scope(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    viewer = accounts.add("viewer@gaa.example.com", "Vera", "Viewer")
    sup = accounts.add("sup@gaa.example.com", "Sid", "Supervisor")
    async with api(*MANAGER) as client:
        for email in ("viewer@gaa.example.com", "sup@gaa.example.com"):
            await client.post(
                f"{BASE}/grants", json={"email": email, "buildingIds": [1]}
            )
    # A grant on the area's building, but no shifts.manage: refused.
    async with api("janitorial.view", user_id=viewer.id) as client:
        viewer_refused = await client.get(f"{BASE}/areas/10/qr")
    # shifts.manage with a grant on building 1: own building allowed, other not.
    async with api("janitorial.shifts.manage", user_id=sup.id) as client:
        own = await client.get(f"{BASE}/areas/10/qr")
        other_building = await client.get(f"{BASE}/areas/20/qr")
    async with api("janitorial.shifts.manage") as client:
        no_grant = await client.get(f"{BASE}/areas/10/qr")
        missing = await client.get(f"{BASE}/areas/99999/qr")
    async with api(*WORK) as client:
        cleaner = await client.get(f"{BASE}/areas/10/qr")
    async with api(*MANAGER) as client:
        issued = await client.get(f"{BASE}/areas/10/qr")
    assert viewer_refused.status_code == 403
    assert own.status_code == 200
    assert other_building.status_code == 403
    assert no_grant.status_code == 403
    assert missing.status_code in {403, 404}
    assert cleaner.status_code == 403
    token = issued.json()["token"]
    assert issued.json()["path"] == f"/a/{token}"
    assert qr.verify_area(token) == issued.json()["areaCode"]


def test_qr_signature_binds_the_code_and_is_stable() -> None:
    token = qr.sign_area("GND-A0010")
    assert token == qr.sign_area("GND-A0010")
    assert qr.verify_area(token) == "GND-A0010"
    assert token.startswith("v1.")
    assert qr.verify_area("v1.GND-A0011." + token.rpartition(".")[2]) is None
    assert qr.verify_area("v9." + token.partition(".")[2]) is None
    assert qr.verify_area("GND-A0010") is None
    assert qr.verify_area("") is None


@pytest.mark.parametrize(
    ("starts", "ends", "now", "allowed"),
    [
        ("06:00", "14:00", time(5, 44), False),  # before start less grace
        ("06:00", "14:00", time(5, 45), True),
        ("06:00", "14:00", time(14, 30), True),
        ("06:00", "14:00", time(14, 31), False),  # after end plus grace
    ],
)
async def test_a_scan_counts_only_while_the_shift_is_on(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    clock: Callable[[datetime], None],
    starts: str,
    ends: str,
    now: time,
    allowed: bool,
) -> None:
    ids = await _roster(api, accounts, starts, ends)
    token = await _area_code(api, 10)
    clock(_at(TODAY, now))
    async with api(*WORK, user_id=ids["maria"]) as client:
        sent = await client.post(f"{BASE}/me/visits", json={"qrToken": token})
    assert sent.status_code == (201 if allowed else 403)


@pytest.mark.parametrize(
    ("day_offset", "now", "allowed"),
    [
        (0, time(23, 0), True),  # evening, same day as the shift starts
        (1, time(2, 0), True),  # after midnight, belongs to yesterday's shift
        (1, time(6, 30), True),  # end plus grace
        (1, time(6, 31), False),
        (0, time(21, 44), False),
    ],
)
async def test_a_shift_crossing_midnight_works_from_its_start_and_end(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    clock: Callable[[datetime], None],
    day_offset: int,
    now: time,
    allowed: bool,
) -> None:
    ids = await _roster(api, accounts, "22:00", "06:00")
    token = await _area_code(api, 10)
    clock(_at(TODAY + timedelta(days=day_offset), now))
    async with api(*WORK, user_id=ids["maria"]) as client:
        sent = await client.post(f"{BASE}/me/visits", json={"qrToken": token})
    assert sent.status_code == (201 if allowed else 403)


async def _assignment(api: Callable[..., httpx.AsyncClient], user_id: UUID) -> str:
    async with api(*WORK, user_id=user_id) as client:
        return (await client.get(f"{BASE}/me/shift-assignments")).json()[0]["id"]


def _clock_path(assignment_id: str) -> str:
    return f"{BASE}/me/shift-assignments/{assignment_id}/clock-in"


async def test_a_cleaner_clocks_in_with_server_time(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    shift = await _assignment(api, ids["maria"])
    async with api(*WORK, user_id=ids["maria"]) as client:
        sent = await client.post(
            _clock_path(shift),
            json={"deviceTime": (datetime.now(UTC) - timedelta(hours=3)).isoformat()},
        )
    assert sent.status_code == 201, sent.text
    body = sent.json()
    assert body["shiftAssignmentId"] == shift
    assert body["duplicate"] is False
    _assert_server_time(body["clockedInAt"])


async def test_a_retry_returns_the_same_record(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    shift = await _assignment(api, ids["maria"])
    key = {"idempotencyKey": "outbox-key-0001"}
    async with api(*WORK, user_id=ids["maria"]) as client:
        first = await client.post(_clock_path(shift), json=key)
        again = await client.post(_clock_path(shift), json=key)
        keyless = await client.post(_clock_path(shift), json={})
    assert first.status_code == 201
    assert again.status_code == keyless.status_code == 200
    assert again.json()["id"] == keyless.json()["id"] == first.json()["id"]
    assert again.json()["clockedInAt"] == first.json()["clockedInAt"]
    assert again.json()["duplicate"] is True


async def test_a_key_cannot_be_reused_for_another_shift(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    shift = await _assignment(api, ids["maria"])
    async with api(*WORK, user_id=ids["maria"]) as client:
        await client.post(
            _clock_path(shift), json={"idempotencyKey": "outbox-key-0001"}
        )
        other = await client.post(
            _clock_path(str(UUID(int=5))), json={"idempotencyKey": "outbox-key-0001"}
        )
    assert other.status_code == 409


async def test_another_cleaners_shift_is_refused_and_nothing_is_written(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    marias = await _assignment(api, ids["maria"])
    async with api(*WORK, user_id=ids["sam"]) as client:
        stolen = await client.post(_clock_path(marias), json={})
        unknown = await client.post(_clock_path(str(UUID(int=7))), json={})
    async with api(*WORK, user_id=ids["maria"]) as client:
        mine = await client.post(_clock_path(marias), json={})
    assert stolen.status_code == unknown.status_code == 404
    # Nothing was recorded for Maria by Sam's attempt: hers is a first clock-in.
    assert mine.status_code == 201
    assert mine.json()["duplicate"] is False


@pytest.mark.parametrize(
    ("now", "allowed"),
    [
        (time(5, 44), False),
        (time(5, 45), True),
        (time(14, 30), True),
        (time(14, 31), False),
    ],
)
async def test_clock_in_respects_the_shift_window(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    clock: Callable[[datetime], None],
    now: time,
    allowed: bool,
) -> None:
    ids = await _roster(api, accounts)
    shift = await _assignment(api, ids["maria"])
    clock(_at(TODAY, now))
    async with api(*WORK, user_id=ids["maria"]) as client:
        sent = await client.post(_clock_path(shift), json={})
    assert sent.status_code == (201 if allowed else 403)


async def test_clock_in_needs_the_work_key_and_a_staff_record(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    shift = await _assignment(api, ids["maria"])
    async with api("janitorial.view", *MANAGER[1:], user_id=ids["maria"]) as client:
        no_key = await client.post(_clock_path(shift), json={})
    async with api(*WORK) as client:
        no_staff = await client.post(_clock_path(shift), json={})
    assert no_key.status_code == no_staff.status_code == 403


async def test_device_time_far_from_now_is_a_422(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    shift = await _assignment(api, ids["maria"])
    async with api(*WORK, user_id=ids["maria"]) as client:
        results = [
            (
                await client.post(_clock_path(shift), json={"deviceTime": value})
            ).status_code
            for value in (
                "0001-01-01T00:00:00Z",
                "9999-12-31T23:59:59Z",
                "2026-12-10T10:00:00",
            )
        ]
    assert results == [422, 422, 422]


async def test_a_cancelled_shift_cannot_be_clocked_in(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    shift = await _assignment(api, ids["maria"])
    async with api(*MANAGER) as client:
        board = (
            await client.get(
                f"{BASE}/shifts",
                params={
                    "site": "GND",
                    "from": TODAY.isoformat(),
                    "to": TODAY.isoformat(),
                },
            )
        ).json()
        row = next(r for r in board["assignments"] if r["id"] == shift)
        await client.patch(
            f"{BASE}/shift-assignments/{shift}",
            json={
                "shiftPatternId": row["shiftPatternId"],
                "zoneId": row["zoneId"],
                "status": "cancelled",
                "expectedRevision": row["revision"],
            },
        )
    async with api(*WORK, user_id=ids["maria"]) as client:
        sent = await client.post(_clock_path(shift), json={})
    assert sent.status_code == 404


async def test_clock_in_records_a_change_event(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    fresh_weather_engine: Engine,
) -> None:
    ids = await _roster(api, accounts)
    shift = await _assignment(api, ids["maria"])
    async with api(*WORK, user_id=ids["maria"]) as client:
        sent = await client.post(_clock_path(shift), json={})
    assert sent.status_code == 201, sent.text
    with fresh_weather_engine.begin() as connection:
        rows = list(
            connection.execute(
                text(
                    "SELECT entity_id, revision, action, actor_id, changes "
                    "FROM change_events WHERE entity = 'shift_clock_in'"
                )
            )
        )
    assert len(rows) == 1
    entity_id, revision, action, actor_id, changes = rows[0]
    assert str(entity_id) == sent.json()["id"]
    assert (revision, action) == (1, "clocked_in")
    assert str(actor_id) == str(ids["maria"])
    assert changes == {"shiftAssignmentId": [None, shift]}


async def test_clock_in_needs_an_active_zone(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    fresh_weather_engine: Engine,
) -> None:
    ids = await _roster(api, accounts)
    shift = await _assignment(api, ids["maria"])
    async with api(*MANAGER) as client:
        board = (
            await client.get(
                f"{BASE}/shifts",
                params={
                    "site": "GND",
                    "from": TODAY.isoformat(),
                    "to": TODAY.isoformat(),
                },
            )
        ).json()
        zone = next(z for z in board["zones"] if z["name"] == "Terminal restrooms")
        off = await client.patch(
            f"{BASE}/zones/{zone['id']}",
            json={
                "name": zone["name"],
                "areaIds": zone["areaIds"],
                "active": False,
                "expectedRevision": zone["revision"],
            },
        )
        assert off.status_code == 200, off.text
    async with api(*WORK, user_id=ids["maria"]) as client:
        sent = await client.post(_clock_path(shift), json={})
    assert sent.status_code == 403
    with fresh_weather_engine.begin() as connection:
        count = connection.execute(
            text("SELECT count(*) FROM shift_clock_ins")
        ).scalar_one()
    assert count == 0
