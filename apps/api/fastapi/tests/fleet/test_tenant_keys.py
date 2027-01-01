from datetime import timedelta
from uuid import UUID, uuid4

from sqlalchemy import select

from src.fleet import tenant_keys
from src.integration_events import IntegrationEvent
from src.notifications.models import Notification
from src.organisations import service
from src.utils.datetime import utc_now

from . import senders
from .support import GUEST, World, phone


def message(w: World, *, back: bool = False, item: str = "1") -> IntegrationEvent:
    at = utc_now() + timedelta(hours=int(back))
    data = senders.KeyEvent(
        item_id=UUID(int=int(item)), key_number="KEY 12", tenancy_id=UUID(int=12)
    )
    return IntegrationEvent(
        uuid4(),
        tenant_keys.BACK if back else tenant_keys.OUT,
        1,
        "tenancies",
        w.org,
        at,
        data,
    )


async def test_reverse_delivery_and_disabled_product(w: World) -> None:
    await service.set_app_enabled(
        w.db, organisation_id=w.org, app_key="fleet", enabled=False
    )
    out = message(w)
    back = message(w, back=True)
    for event in (back, out, out, back):
        await tenant_keys.receive(w.db, event)
    await service.set_app_enabled(
        w.db, organisation_id=w.org, app_key="fleet", enabled=True
    )
    await w.db.commit()
    path = await w.key()
    assert not (await w.call(path))["with_tenant"]
    await service.set_app_enabled(
        w.db, organisation_id=w.org, app_key="fleet", enabled=False
    )
    await tenant_keys.receive(w.db, message(w, item="2"))
    await service.set_app_enabled(
        w.db, organisation_id=w.org, app_key="fleet", enabled=True
    )
    await w.db.commit()
    assert (await w.call(path))["with_tenant"]
    assert (await w.call("/keys"))["data"][0]["with_tenant"]
    await w.call(path + "/sign-out", phone(**GUEST), code=409)


async def test_retirement_waits_for_tenant_return(w: World) -> None:
    path = await w.key()
    await tenant_keys.receive(w.db, message(w))
    await w.db.commit()
    body = {"reason": "No longer used"}
    refused = await w.call(path + "/retire", body, code=409)
    assert "with a tenant" in refused["detail"]
    assert (await w.call(path))["status"] == "in"
    assert (await w.call(path + "/history"))["count"] == 0
    await tenant_keys.receive(w.db, message(w, back=True))
    await w.db.commit()
    assert (await w.call(path + "/retire", body))["action"] == "retired"


async def test_conflict_alert_once(w: World) -> None:
    path = await w.key()
    await w.call(path + "/sign-out", phone(holder_user_id=str(w.driver.id)))
    await w.call(
        path + "/hand-over", phone(holder_user_id=str(w.manager.id)), by=w.driver
    )
    out = message(w)
    for event in (out, out, message(w, back=True), out):
        await tenant_keys.receive(w.db, event)
    await w.db.commit()
    assert not (await w.call(path))["with_tenant"]
    assert (await w.call(path))["offered_to"] == str(w.manager.id)
    alerts = (
        await w.db.scalars(
            select(Notification).where(
                Notification.event_key == "fleet.tenant_conflict"
            )
        )
    ).all()
    assert len(alerts) == 2
    assert {a.recipient_user_id for a in alerts} == {w.owner.id, w.manager.id}
    assert all("Key 12" in a.body and "Visitor" not in a.body for a in alerts)
