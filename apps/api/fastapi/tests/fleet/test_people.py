"""What the pages need beside the records: rights and names."""

from src.organisations import service
from src.organisations.models import MembershipRole
from tests.factories import make_user
from tests.organisations.support import make_org

from .support import API, World, phone


async def test_rights_follow_the_role(w: World) -> None:
    mine = await w.call("/me", by=w.driver)
    assert mine["user_id"] == str(w.driver.id)
    assert mine["can"] == [
        "fleet.defects.report",
        "fleet.keys.hand_over",
        "fleet.vehicles.check",
        "fleet.vehicles.read",
    ]
    assert "fleet.key_places.read" not in (await w.call("/me"))["can"]


async def test_colleagues_only_for_who_hands_out_keys(w: World) -> None:
    names = {
        row["user_id"]: row
        for row in (await w.call("/colleagues", by=w.driver))["data"]
    }
    assert names.keys() == {str(u.id) for u in (w.owner, w.driver, w.manager)}
    assert all(row.keys() == {"user_id", "name"} for row in names.values())
    outsider = await make_user(w.db)
    await make_org(
        w.db, "Other", members=((outsider, MembershipRole.OWNER),), apps=("fleet",)
    )
    for url in ("/me", "/colleagues"):
        await w.call(url, by=outsider, code=404)
        assert (await w.client.get(API + url)).status_code == 401


async def test_member_without_a_role_sees_no_colleagues(w: World) -> None:
    plain = await make_user(w.db)
    await service.add_member(
        w.db, organisation_id=w.org, user_id=plain.id, role=MembershipRole.MEMBER
    )
    await w.db.commit()
    assert (await w.call("/me", by=plain))["can"] == []
    await w.call("/colleagues", by=plain, code=403)


async def test_records_carry_names(w: World) -> None:
    w.driver.first_name, w.driver.last_name = "Ada", "Example"
    w.manager.first_name, w.manager.last_name = "Ben", "Example"
    await w.db.commit()
    car = await w.vehicle()
    await w.call(car + "/checks", await w.check(car), by=w.driver, code=201)
    assert (await w.call(car))["checked_by_name"] == "Ada Example"
    assert (await w.call(car + "/checks"))["data"][0][
        "checked_by_name"
    ] == "Ada Example"
    await w.call(
        car + "/defects", phone(safety=False, note="Dent"), by=w.driver, code=201
    )
    fault = (await w.call("/defects"))["data"][0]
    assert (fault["reported_by_name"], fault["repaired_by_name"]) == (
        "Ada Example",
        None,
    )
    assert fault["point_label"] is None
    failed = await w.check(car)
    failed["answers"][0] |= {"answer": "fault", "remark": "Worn"}
    await w.call(car + "/checks", failed, by=w.driver, code=201)
    points = {row["point_label"] for row in (await w.call("/defects"))["data"]}
    assert points == {None, "Tyres"}
    key = await w.key()
    await w.call(
        key + "/sign-out",
        phone(holder_user_id=str(w.driver.id), note="Desk remark"),
        by=w.manager,
    )
    seen = await w.call(key)
    assert seen["holder_member_name"] == "Ada Example"
    assert seen["signed_out_by_name"] == "Ben Example"
    history = (await w.call(key + "/history", by=w.manager))["data"]
    assert len(history) == 1
    event = history[0]
    assert event["recorded_by"] == str(w.manager.id)
    assert event["action"] == "signed_out"
    for field in (
        "recorded_by_name",
        "holder_member_name",
        "holder_name",
        "holder_company",
        "offered_to_name",
        "note",
    ):
        assert event[field] is None
