from datetime import timedelta
from uuid import UUID

import pytest

from src.fleet.models import Defect
from src.organisations import entitlements, service
from src.utils.timezones import local_today

from .support import VEHICLE, World, phone


async def test_drive_dates_and_day_view(w: World) -> None:
    past = (local_today() - timedelta(days=1)).isoformat()
    path = await w.vehicle(service_due_on=past)
    row = await w.call(path)
    assert row["licence_until"] is None
    assert row["service_overdue"]
    assert row["drive"] == "check_first"
    assert row["reasons"] == ["not_checked_today"]
    await w.call(path + "/checks", await w.check(path), code=201, by=w.driver)
    assert (await w.call("/vehicles?drive=yes"))["count"] == 1
    await w.call(path, {"insurance_until": past, "licence_until": past}, method="PATCH")
    day = (await w.call("/vehicles/today"))["data"][0]
    assert day == await w.call(path)
    assert day["drive"] == "no"
    assert set(day["reasons"]) == {"licence_ended", "insurance_ended"}
    assert day["checked_by"] == str(w.driver.id)
    assert (await w.call(path + "/history"))["count"] == 2
    await w.call(path + "/retire", {"reason": "End"})
    assert (await w.call("/vehicles/today"))["count"] == 0
    assert (await w.call("/vehicles?drive=no"))["count"] == 1
    await w.call("/vehicles", VEHICLE | {"number": "VEHICLE 3"}, code=409)
    await w.call(path + "/block", phone(reason="Stop"), code=409)


async def test_change_vehicle_details_and_dates(w: World) -> None:
    path = await w.vehicle(service_due_on="2027-01-12")
    fields = {
        "name": "Ramp van",
        "registration": "V12",
        "home_place": "Bay 4",
        "asset_code": "A2",
    }
    row = await w.call(path, fields | {"service_due_on": "2027-01-13"}, method="PATCH")
    for field, value in fields.items():
        assert row[field] == value
    assert (await w.call("/vehicles?q=V12"))["data"] == [row]
    await w.call(path, fields, method="PATCH")
    await w.call(path, {}, method="PATCH")
    history = (await w.call(path + "/history"))["data"]
    changed = [e for e in history if e["action"] == "changed"]
    assert {e["recorded_by"] for e in changed} == {str(w.owner.id)}
    assert {e["text_field"]: (e["old_text"], e["new_text"]) for e in changed} == {
        "name": ("Vehicle 3", "Ramp van"),
        "registration": (None, "V12"),
        "home_place": ("Depot", "Bay 4"),
        "asset_code": (None, "A2"),
    }
    assert len(history) == 5
    date_event = next(e for e in history if e["action"] == "dates_changed")
    assert date_event["date_field"] == "service_due_on"
    assert date_event["old_date"] == "2027-01-12"
    assert date_event["new_date"] == "2027-01-13"
    for invalid in (
        {"name": None},
        {"home_place": None},
        {"name": "  "},
        {"kind": "bus"},
        {"number": "V2"},
    ):
        await w.call(path, invalid, method="PATCH", code=422)
    assert (await w.call(path)) == row
    cleared = await w.call(
        path, {"asset_code": None, "registration": None}, method="PATCH"
    )
    assert cleared["asset_code"] is None
    assert cleared["registration"] is None
    await w.call(path + "/retire", {"reason": "End"})
    await w.call(path, fields, method="PATCH", code=409)


async def test_repair_and_release(w: World) -> None:
    path = await w.vehicle()
    block = phone(reason="Hold")
    first = await w.call(path + "/block", block)
    report = phone(safety=True, note="Repair")
    defect = await w.call(path + "/defects", report, by=w.driver, code=201)
    assert (await w.call(path))["block_id"] == first["id"]
    assert (await w.call(path))["blocked_reason"] == "Hold"
    await w.call(path + "/release", await w.release(path), code=409)
    await w.call("/defects/" + defect["id"] + "/repair", {"note": "Fixed"})
    assert defect == await w.call(path + "/defects", report, by=w.driver, code=201)
    await w.call(path + "/release", await w.release(path), code=409)
    release = await w.release(path)
    result = await w.call(path + "/release", release, by=w.manager)
    assert result == await w.call(path + "/release", release, by=w.manager)
    assert first == await w.call(path + "/block", block)
    assert (await w.call(path))["status"] == "in_service"
    await w.call(path + "/block", phone(reason="Stop"))
    await w.call(path + "/release", await w.release(path))
    assert (await w.call("/defects?open=false&safety=true"))["count"] == 1


async def test_paging_and_filters(w: World) -> None:
    path = await w.vehicle(registration="Test registration")
    await w.vehicle(number="Vehicle 4", kind="bus")
    await w.call(path + "/block", phone(reason="Hold"))
    assert (await w.call("/vehicles?kind=car&q=registration&status=blocked"))[
        "count"
    ] == 1
    assert (await w.call("/vehicles/today?size=1&page=2"))["count"] == 2
    assert (await w.call("/vehicles?q=Vehicle&drive=check_first"))["count"] == 1
    assert (await w.call("/vehicles?q=3&drive=no"))["count"] == 1


async def test_report_and_block_retry_conflicts(w: World) -> None:
    path = await w.vehicle()
    report = phone(note="Repair", safety=False)
    await w.call(path + "/defects", report, code=201)
    await w.call(path + "/defects", report | {"safety": True}, code=409)
    assert (await w.call(path))["status"] == "in_service"
    block = phone(reason="First reason")
    await w.call(path + "/block", block)
    await w.call(path + "/block", block | {"reason": "Other"}, code=409)
    release = await w.release(path)
    await w.call(path + "/release", release)
    await w.call(
        path + "/release", release | {"client_time": "2026-12-20T11:40:00Z"}, code=409
    )
    assert (await w.call(path + "/history"))["count"] == 2


async def test_new_block_and_non_safety_repair(w: World) -> None:
    path = await w.vehicle()
    first = await w.call(path + "/block", phone(reason="First"))
    delayed = await w.release(path)
    assert delayed["block_id"] == first["id"]
    await w.call(path + "/release", await w.release(path))
    assert (await w.call(path))["block_id"] is None
    await w.call(path + "/block", phone(reason="Second"))
    await w.call(path + "/release", delayed, code=409)
    defect = await w.call(path + "/defects", phone(safety=False, note="Dent"), code=201)
    await w.call("/defects/" + defect["id"] + "/repair", {"note": "Fixed"})
    await w.call(path + "/release", await w.release(path), code=409)
    await w.call(path + "/release", await w.release(path), by=w.manager)


async def test_a_change_the_page_did_not_show_is_never_undone(w: World) -> None:
    path = await w.vehicle()
    opened = {"home_place": "Depot", "registration": None}
    await w.call(path, {"home_place": "Hangar 2", "seen": opened}, method="PATCH")
    late = await w.call(
        path, {"home_place": "Hangar 3", "seen": opened}, method="PATCH", code=409
    )
    assert "changed where it belongs" in late["detail"]
    both = {"home_place": "Hangar 3", "registration": "P 1", "seen": opened}
    await w.call(path, both, method="PATCH", code=409)
    row = await w.call(path)
    assert (row["home_place"], row["registration"]) == ("Hangar 2", None)
    # Another field, or the same value a second time, stands in nobody's way.
    await w.call(path, {"registration": "P 1", "seen": opened}, method="PATCH")
    await w.call(path, {"home_place": "Hangar 2", "seen": opened}, method="PATCH")
    assert (await w.call(path + "/history"))["count"] == 2
    blind = {"home_place": "Hangar 3", "seen": {"registration": "P 1"}}
    refused = await w.call(path, blind, method="PATCH", code=422)
    assert "what the page showed" in str(refused)


async def test_the_page_knows_beforehand_what_stops_a_release(
    w: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = await w.vehicle()
    fault = await w.call(path + "/defects", phone(safety=True, note="Brakes"), code=201)
    assert (await w.call(path))["release_stop"] == "open_fault"
    # Somebody who may not release is told nothing.
    assert (await w.call(path, by=w.driver))["release_stop"] is None
    await w.call(f"/defects/{fault['id']}/repair", {"note": "New pads"})
    row = await w.call(path)
    assert row["release_stop"] == "own_repair"
    defect = await w.db.get_one(Defect, UUID(fault["id"]))
    defect.work_order_status = "open"
    monkeypatch.setitem(entitlements.PRODUCTS, "workorders", "Work orders")
    await service.set_app_enabled(
        w.db, organisation_id=w.org, app_key="workorders", enabled=True
    )
    await w.db.commit()
    row = await w.call(path)
    assert row["release_stop"] == "unfinished_order"
    release = phone(block_id=row["block_id"])
    refused = await w.call(path + "/release", release, code=409)
    assert "not finished yet" in refused["detail"]
