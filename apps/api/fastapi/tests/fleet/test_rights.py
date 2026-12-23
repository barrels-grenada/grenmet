import pytest
from sqlalchemy import select

from src.audit.models import AuditEntry
from src.auth import service as auth
from src.notifications.models import Notification
from src.organisations import role_bundles, service
from src.organisations.models import Membership, MembershipRole
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

from .support import API, KEY, VEHICLE, World, phone


async def test_grants_and_places(w: World, monkeypatch: pytest.MonkeyPatch) -> None:
    path = await w.key()
    await w.call("/keys", by=w.driver, code=403)
    await w.call("/defects", by=w.driver, code=403)
    await w.grant(w.driver, "team")
    await w.call("/keys", by=w.driver, code=403)
    await w.grant(w.driver, "workshop")
    await w.call("/defects", by=w.driver)
    await w.call("/keys", by=w.driver, code=403)
    await w.call(path, {"opens": "Changed place"}, method="PATCH")
    await w.call(path + "/sign-out", phone(holder_user_id=str(w.driver.id)))
    assert (await w.call("/keys/mine", by=w.driver))["data"][0]["opens"] is None
    monkeypatch.setattr(
        role_bundles,
        "ROLE_BUNDLES",
        {**role_bundles.ROLE_BUNDLES, "fleet-reader": frozenset({"fleet.keys.read"})},
    )
    await w.grant(w.driver, "reader")
    assert (await w.call(path, by=w.manager))["opens"] == "Changed place"
    assert (await w.call(path, by=w.driver))["opens"] is None
    history = (await w.call(path + "/history", by=w.driver))["data"]
    assert any(entry["action"] == "changed" for entry in history)
    assert all("opens" not in entry for entry in history)
    assert "place" not in str(history)
    for url in ("/keys", "/keys/mine"):
        result = await w.call(url, by=w.driver)
        assert result["count"] > 0
        assert all(row["opens"] is None for row in result["data"])
        assert "place" not in str(result)
    assert (await w.call("/keys?q=place", by=w.driver))["count"] == 0
    assert (await w.call("/keys?opens=unrelated", by=w.driver))["count"] == 1
    await w.call("/keys/search", {"opens": "place"}, by=w.driver, code=403)
    await w.grant(w.driver, "keys-officer")
    assert (await w.call(path, by=w.driver))["opens"] == "Changed place"
    matches = await w.call("/keys/search", {"opens": "place"}, by=w.driver)
    assert matches["count"] == 1
    assert matches["data"][0]["opens"] == "Changed place"
    assert all(
        "opens" not in row
        for row in (await w.call(path + "/history", by=w.driver))["data"]
    )
    changes = (
        await w.db.scalars(
            select(AuditEntry.changes).where(AuditEntry.record_type.like("fleet%"))
        )
    ).all()
    assert changes
    assert "place" not in str(changes)
    assert "place" not in str((await w.db.scalars(select(Notification.body))).all())


async def test_former_member_still_holds_key(w: World) -> None:
    path = await w.key()
    await w.call(path + "/sign-out", phone(holder_user_id=str(w.driver.id)))
    member_id = await w.db.scalar(
        select(Membership.id).where(
            Membership.organisation_id == w.org, Membership.user_id == w.driver.id
        )
    )
    response = await w.client.delete(
        f"/api/v1/organisations/{w.org}/members/{member_id}",
        headers=headers_for(w.owner, w.org),
    )
    assert response.status_code == 204, response.text
    await w.db.refresh(w.driver)
    assert w.driver.is_active
    left = await w.call("/keys?left=true")
    assert left["count"] == 1
    assert left["data"][0]["holder_user_id"] == str(w.driver.id)
    assert (await w.call(path))["left"]
    await w.call(path + "/take-back", phone())
    await w.call(path + "/sign-out", phone(holder_user_id=str(w.driver.id)), code=422)


async def test_account_leaves_with_key(w: World) -> None:
    path = await w.key()
    await w.call(path + "/sign-out", phone(holder_user_id=str(w.driver.id)))
    assert (await w.call("/keys?left=true"))["count"] == 0
    await auth.delete_user(session=w.db, user=w.driver)
    await w.db.commit()
    result = await w.call("/keys?left=true")
    assert result["count"] == 1
    assert result["data"][0]["holder_user_id"] == str(w.driver.id)
    await w.call(path + "/take-back", phone())
    assert (await w.call("/keys?left=true"))["count"] == 0


async def test_collection_isolation_and_product_gate(w: World) -> None:
    vehicle = await w.vehicle()
    await w.call(vehicle + "/defects", phone(safety=False, note="Fault"), code=201)
    await w.key()
    user = await make_user(w.db)
    other = await make_org(
        w.db, "Other", members=((user, MembershipRole.OWNER),), apps=("fleet",)
    )
    for url in ("/keys", "/keys/mine", "/vehicles", "/vehicles/today", "/defects"):
        await w.call(url, by=user, code=404)
        result = await w.client.get(API + url, headers=headers_for(user, other.id))
        assert result.status_code == 200
        assert result.json()["count"] == 0
    for url, data in (
        ("/keys", KEY),
        ("/keys/search", {"opens": "place"}),
        ("/vehicles", VEHICLE),
    ):
        await w.call(url, data, by=user, code=404)
    await service.set_app_enabled(
        w.db, organisation_id=w.org, app_key="fleet", enabled=False
    )
    await w.db.commit()
    await w.call("/vehicles", code=403)
    await w.call("/keys", code=403)
