import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from src.fleet import check_lists, checks
from src.fleet.models import Vehicle, VehicleEvent
from src.organisations import entitlements, service
from src.outbox import Outbox
from src.utils import timezones
from src.utils.datetime import utc_now

from .support import World, phone


@pytest.fixture
def check_clock(monkeypatch: pytest.MonkeyPatch) -> datetime:
    now = datetime(2026, 12, 30, 12, tzinfo=UTC).replace(tzinfo=None)
    monkeypatch.setattr(checks, "utc_now", lambda: now)
    monkeypatch.setattr(timezones, "utc_now", lambda: now)
    return now


async def test_complete_answers_and_versions(w: World) -> None:
    path = await w.vehicle(kind="trailer")
    body = await w.check(path)
    answers = body["answers"]
    assert "fuel" not in {a["key"] for a in answers}
    for invalid in (
        answers[:-1],
        answers + answers[:1],
        [{"key": "unknown", "answer": "ok"}, *answers[1:]],
    ):
        await w.call(path + "/checks", body | {"answers": invalid}, code=422)
    for value in ("not_applicable", "fault"):
        answers[0]["answer"] = value
        await w.call(path + "/checks", body, code=422)
    answers[0].update(answer="not_applicable", remark="Skip")
    await w.call(path + "/checks", body, code=422)
    body = await w.check(path)
    body["answers"][-1]["answer"] = "not_applicable"
    await w.call(path + "/checks", body, code=422)
    body["answers"][-1]["remark"] = "Not fitted"
    await w.call(path + "/checks", body | {"list_version": 3}, code=422)
    result = await w.call(path + "/checks", body, code=201)
    assert result["answers"] == [{"remark": None, **a} for a in body["answers"]]
    assert result["list_version"] == 1
    assert "first_aid" in {a["key"] for a in answers}
    await w.call(path + "/checks", await w.check(path, list_version=2), code=422)


async def test_versions_and_safety_upgrade(
    w: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(entitlements.PRODUCTS, "workorders", "Work orders")
    await service.set_app_enabled(
        w.db, organisation_id=w.org, app_key="workorders", enabled=True
    )
    await w.db.commit()
    path = await w.vehicle()
    (original,) = check_lists.LISTS["car"]
    old = original.model_copy(deep=True)
    next(p for p in old.points if p.key == "brakes").safety = False
    current = original.model_copy(update={"version": 2})
    monkeypatch.setitem(check_lists.LISTS, "car", (old, current))
    body = await w.check(path, list_version=1)
    brake = next(a for a in body["answers"] if a["key"] == "brakes")
    brake.update(answer="fault", remark="Pedal sticks")
    assert (await w.call(path + "/checks", body, code=201))["result"] == "faults"
    first = (await w.call("/defects"))["data"][0]
    assert not first["safety"]
    assert first["request_id"] is None
    assert (await w.call(path))["status"] == "in_service"

    brake["remark"] = "Brakes do not engage"
    for _ in range(2):
        failed = phone(list_version=2, release_id=None, answers=body["answers"])
        assert (await w.call(path + "/checks", failed, code=201))["result"] == "failed"
        assert (await w.call(path))["status"] == "blocked"
    defects = await w.call("/defects")
    assert defects["count"] == 1
    upgraded = defects["data"][0]
    assert upgraded["id"] == first["id"]
    assert upgraded["safety"]
    assert upgraded["request_id"]
    assert (await w.call(path + "/history"))["count"] == 1
    message = (
        await w.db.scalars(
            select(Outbox.payload).where(Outbox.topic == "workorders.open")
        )
    ).one()
    assert message["title"] == "Vehicle 3: Brakes"
    assert message["description"] == "Brakes do not engage"
    assert message["priority"] == "urgent"
    third = original.model_copy(update={"version": 3})
    monkeypatch.setitem(check_lists.LISTS, "car", (old, current, third))
    await w.call(path + "/checks", await w.check(path, list_version=1), code=422)


async def test_equipment_depends_on_kind(w: World) -> None:
    for kind, optional in (
        ("tractor", {"windscreen", "belts", "mirrors", "horn"}),
        ("other", {"windscreen", "belts", "mirrors", "horn"}),
        ("trailer", {"brakes", "lights"}),
    ):
        path = await w.vehicle(kind=kind, number=kind)
        checklist = await w.call(path + "/check-list")
        assert checklist["version"] == 1
        points = {p["key"]: p for p in checklist["points"]}
        assert "first_aid" in points
        if kind != "trailer":
            assert points["fuel"]["label"] == "Fuel or charge"
        body = await w.check(path)
        for key in optional:
            assert points[key]["may_not_apply"]
            answer = next(a for a in body["answers"] if a["key"] == key)
            answer.update(answer="not_applicable", remark="Not fitted")
        await w.call(path + "/checks", body, code=201)
    car = await w.vehicle()
    for point in (await w.call(car + "/check-list"))["points"]:
        if point["safety"]:
            assert not point["may_not_apply"]


async def test_release_invalidates_the_failure_without_reviving_a_pass(
    w: World,
) -> None:
    path = await w.vehicle()
    await w.call(path + "/checks", await w.check(path), code=201)
    body = await w.check(path)
    body["answers"][0].update(answer="fault", remark="Flat tyre")
    await w.call(path + "/checks", body, code=201)
    assert "failed_today" in (await w.call(path))["reasons"]
    defect = (await w.call("/defects"))["data"][0]
    await w.call("/defects/" + defect["id"] + "/repair", {"note": "Replaced"})
    await w.call(path + "/release", await w.release(path), by=w.manager)
    row = await w.call(path)
    assert row["drive"] == "check_first"
    assert row["reasons"] == ["not_checked_today"]
    assert row["checked_by"] is None
    assert row["result"] is None
    assert (await w.call("/vehicles/today"))["data"] == [row]
    assert (await w.call("/vehicles?drive=check_first"))["data"] == [row]
    assert (await w.call(path + "/checks"))["count"] == 2
    await w.call(path + "/checks", await w.check(path), code=201)
    assert (await w.call(path))["drive"] == "yes"


async def test_replay_and_odometer(w: World) -> None:
    path = await w.vehicle()
    body = await w.check(path, odometer_km=999999)
    a, b = await asyncio.gather(
        w.call(path + "/checks", body, code=201),
        w.call(path + "/checks", body, code=201),
    )
    assert a == b
    assert (await w.call(path + "/checks"))["count"] == 1
    await w.call(path + "/checks", body | {"note": "Changed"}, code=409)
    low = await w.check(path, odometer_km=99)
    await w.call(path + "/checks", low, code=422)
    await w.call(path + "/checks", low | {"odometer_corrected": True}, code=201)
    # A late upload and a check without a reading cannot displace the correction.
    late = await w.check(
        path,
        odometer_km=999998,
        client_time=(utc_now() - timedelta(hours=1)).isoformat(),
    )
    await w.call(path + "/checks", late, code=201)
    await w.call(path + "/checks", await w.check(path), code=201)
    await w.call(path + "/checks", await w.check(path, odometer_km=98), code=422)
    await w.call(path + "/checks", await w.check(path, odometer_km=100), code=201)


async def test_late_failure_and_repeat(w: World) -> None:
    path = await w.vehicle()
    body = await w.check(
        path, client_time=(utc_now() - timedelta(hours=49)).isoformat()
    )
    body["answers"][0].update(answer="fault", remark="Private remark")
    result = await w.call(path + "/checks", body, code=201)
    assert result["result"] == "failed"
    assert result["check_day"] is None
    today = (await w.call("/vehicles/today"))["data"][0]
    assert today["checked_by"] is None
    assert today["drive"] == "no"
    assert today["status"] == "blocked"
    await w.call(
        path + "/checks",
        body | {"client_time": utc_now().isoformat(), "client_key": str(uuid4())},
        code=201,
    )
    assert "failed_today" in (await w.call(path))["reasons"]
    assert (await w.call("/defects?open=true&safety=true"))["count"] == 1
    assert (await w.call(path + "/history"))["count"] == 1


async def test_day_border_and_non_safety_fault(w: World, check_clock: datetime) -> None:
    path = await w.vehicle()
    today = timezones.local_today()
    border = check_clock.replace(hour=4)
    body = await w.check(path, client_time=(border - timedelta(seconds=1)).isoformat())
    result = await w.call(path + "/checks", body, code=201)
    assert result["check_day"] == (today - timedelta(days=1)).isoformat()
    assert (await w.call(path))["drive"] == "check_first"
    body = await w.check(path, client_time=border.isoformat())
    body["answers"][-1].update(answer="fault", remark="Restock")
    result = await w.call(path + "/checks", body, code=201)
    assert result["result"] == "faults"
    assert result["effective_at"] == body["client_time"] + "Z"
    assert result["check_day"] == today.isoformat()
    assert (await w.call(path))["drive"] == "yes"
    assert (await w.call("/defects?open=true&safety=false"))["count"] == 1
    future = await w.check(
        path, client_time=(check_clock + timedelta(days=2)).isoformat()
    )
    result = await w.call(path + "/checks", future, code=201)
    assert result["effective_at"] == result["received_at"]


async def test_pass_before_release_and_delayed_upload(w: World) -> None:
    path = await w.vehicle()
    await w.call(path + "/checks", await w.check(path), code=201)
    await w.call(path + "/block", phone(reason="Hold"))
    delayed = await w.check(path)
    await w.call(path + "/release", await w.release(path))
    assert (await w.call(path))["drive"] == "check_first"
    await w.call(path + "/checks", delayed, code=201)
    assert (await w.call(path))["result"] is None
    await w.call(path + "/checks", await w.check(path), code=201)
    assert (await w.call(path))["drive"] == "yes"
    delayed["answers"][0].update(answer="fault", remark="Flat tyre")
    delayed["client_key"] = str(uuid4())
    await w.call(path + "/checks", delayed, code=201)
    row = await w.call(path)
    assert row["status"] == "blocked"
    assert row["result"] == "passed"


@pytest.mark.parametrize("clock", [timedelta(hours=1), timedelta(seconds=-5)])
async def test_a_check_counts_for_the_release_it_was_made_after(
    w: World, check_clock: datetime, clock: timedelta
) -> None:
    """The clock of the phone does not decide: it can be ahead or behind."""
    path = await w.vehicle()
    when = (check_clock + clock).isoformat()
    before = await w.check(path, client_time=when)
    blocked = await w.call(path + "/block", phone(reason="Hold"))
    during = await w.check(path, client_time=when)
    released = await w.call(path + "/release", await w.release(path))
    assert released["id"] != blocked["id"]
    for stale in (before, during):
        kept = await w.call(path + "/checks", stale, code=201)
        assert kept["release_id"] is None
        assert (await w.call(path))["drive"] == "check_first"
    fresh = await w.check(path, client_time=when)
    assert fresh["release_id"] == released["id"]
    await w.call(path + "/checks", fresh, code=201)
    row = await w.call(path)
    assert (row["drive"], row["release_id"]) == ("yes", released["id"])
    # The next release asks for a check again.
    await w.call(path + "/block", phone(reason="Hold"))
    await w.call(path + "/release", await w.release(path))
    assert (await w.call(path))["drive"] == "check_first"


async def test_an_old_queued_check_still_records_safety_faults(w: World) -> None:
    path = await w.vehicle()
    queued = await w.check(path)
    del queued["release_id"]
    await w.call(path + "/block", phone(reason="Hold"))
    await w.call(path + "/release", await w.release(path))

    saved = await w.call(path + "/checks", queued, code=201)
    assert saved["release_id"] is None
    assert saved == await w.call(path + "/checks", queued, code=201)
    assert (await w.call(path))["drive"] == "check_first"

    queued["answers"][0].update(answer="fault", remark="Flat tyre")
    queued["client_key"] = str(uuid4())
    await w.call(path + "/checks", queued, code=201)
    assert (await w.call(path))["status"] == "blocked"


async def test_an_old_api_release_requires_a_new_check(w: World) -> None:
    path = await w.vehicle()
    await w.call(path + "/checks", await w.check(path), code=201)
    assert (await w.call(path))["drive"] == "yes"
    vehicle_id = UUID((await w.call(path))["id"])
    vehicle = await w.db.get(Vehicle, vehicle_id, with_for_update=True)
    assert vehicle is not None
    vehicle.released_at = utc_now()
    release = VehicleEvent(
        organisation_id=w.org,
        vehicle_id=vehicle_id,
        recorded_by=w.owner.id,
        recorded_at=vehicle.released_at,
        action="released",
    )
    w.db.add(release)
    await w.db.commit()

    row = await w.call(path)
    assert (row["drive"], row["release_id"]) == ("check_first", str(release.id))


async def test_earlier_reading_and_safety_override(w: World) -> None:
    path = await w.vehicle()
    await w.call(path + "/checks", await w.check(path, odometer_km=200), code=201)
    earlier = (utc_now() - timedelta(hours=1)).isoformat()
    await w.call(
        path + "/checks",
        await w.check(path, odometer_km=100, client_time=earlier),
        code=201,
    )
    fault = await w.check(path, odometer_km=50)
    fault["answers"][0].update(answer="fault", remark="Flat tyre")
    result = await w.call(path + "/checks", fault, code=201)
    assert result["odometer_km"] == 50
    assert (await w.call(path))["status"] == "blocked"


@pytest.mark.parametrize("when", ["0001-01-01T00:00:00+12:00", "9999-12-31T23:59:59Z"])
async def test_extreme_time(w: World, when: str) -> None:
    path = await w.vehicle()
    await w.call(path + "/checks", await w.check(path, client_time=when), code=422)
