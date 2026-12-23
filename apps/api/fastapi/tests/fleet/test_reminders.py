from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.fleet import reminders
from src.notifications.models import Notification
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from .support import GUEST, World, phone


async def test_dates_and_missed_days(w: World) -> None:
    today = local_today()
    now = utc_now()
    path = await w.vehicle(
        service_due_on=(today + timedelta(days=30)).isoformat(),
        licence_until=(today + timedelta(days=8)).isoformat(),
        insurance_until=today.isoformat(),
    )
    other = await w.vehicle(number="Vehicle 4", service_due_on=today.isoformat())
    await w.call(other + "/retire", {"reason": "End"})
    assert await reminders.sweep(w.db, now) == 6
    assert await reminders.sweep(w.db, now) == 0
    later = now + timedelta(days=3)
    assert await reminders.sweep(w.db, later) == 4
    assert await reminders.sweep(w.db, later) == 0
    await w.call(path, {"licence_until": today.isoformat()}, method="PATCH")
    assert await reminders.sweep(w.db, later) == 2
    assert await reminders.sweep(w.db, later) == 0
    await w.call(
        path,
        {"service_due_on": (today + timedelta(days=5)).isoformat()},
        method="PATCH",
    )
    assert await reminders.sweep(w.db, later) == 2
    assert await reminders.sweep(w.db, later) == 0
    assert await reminders.sweep(w.db, later + timedelta(days=40)) == 2


async def test_overdue_once_per_deadline(w: World) -> None:
    path = await w.key()
    now = utc_now()
    due = (now - timedelta(days=1)).isoformat()
    await w.call(
        path + "/sign-out", phone(holder_user_id=str(w.driver.id), due_back_at=due)
    )
    assert (await w.call("/keys?overdue=true"))["count"] == 1
    assert await reminders.sweep(w.db, now) == 3
    assert await reminders.sweep(w.db, now + timedelta(days=3)) == 0
    await w.call(
        path + "/hand-over",
        phone(**GUEST, due_back_at=(now - timedelta(hours=1)).isoformat()),
    )
    assert await reminders.sweep(w.db, now) == 2
    assert await reminders.sweep(w.db, now) == 0
    alerts = (
        await w.db.scalars(
            select(Notification.body).where(
                Notification.event_key == "fleet.key_overdue"
            )
        )
    ).all()
    assert len(alerts) == 5
    assert all("Visitor" not in body and "Key 12" in body for body in alerts)


async def test_contractor_cleanup_follows_each_return(w: World) -> None:
    path = await w.key()
    now = utc_now()
    await w.call(path + "/sign-out", phone(**GUEST))
    assert await reminders.sweep(w.db, now + timedelta(days=400), cleanup=True) == 0
    await w.call(path + "/take-back", phone())
    assert await reminders.sweep(w.db, now + timedelta(days=364), cleanup=True) == 0
    assert await reminders.sweep(w.db, now + timedelta(days=367), cleanup=True) == 2
    assert await reminders.sweep(w.db, now + timedelta(days=367), cleanup=True) == 0
    history = (await w.call(path + "/history"))["data"]
    assert len(history) == 2
    assert all(e["holder_removed_at"] for e in history)
    assert all(
        e["holder_name"] is None and e["holder_company"] is None for e in history
    )


async def test_lost_key_cleanup_starts_at_retirement(w: World) -> None:
    path = await w.key()
    now = utc_now()
    await w.call(path + "/sign-out", phone(**GUEST))
    await w.call(path + "/lost", phone(reason="Missing."))
    assert await reminders.sweep(w.db, now + timedelta(days=400), cleanup=True) == 0
    await w.call(path + "/retire", {"reason": "Never recovered"})
    assert await reminders.sweep(w.db, now + timedelta(days=364), cleanup=True) == 0
    later = now + timedelta(days=367)
    assert await reminders.sweep(w.db, later, cleanup=True) == 2
    assert await reminders.sweep(w.db, later, cleanup=True) == 0
    history = (await w.call(path + "/history"))["data"]
    assert all(
        e["holder_name"] is None and e["holder_company"] is None for e in history
    )
    assert sum(e["holder_removed_at"] is not None for e in history) == 2


async def test_off_product_does_not_remind_or_prevent_removal(w: World) -> None:
    from src.organisations import service

    key = await w.key()
    await w.call(key + "/sign-out", phone(**GUEST))
    await w.call(key + "/take-back", phone())
    await w.vehicle(licence_until=local_today().isoformat())
    await service.set_app_enabled(
        w.db, organisation_id=w.org, app_key="fleet", enabled=False
    )
    await w.db.commit()
    assert await reminders.sweep(w.db, utc_now()) == 0
    assert (
        await reminders.sweep(w.db, utc_now() + timedelta(days=367), cleanup=True) == 2
    )


async def test_failure_rolls_back_only_one_organisation(
    w: World, monkeypatch: Any
) -> None:
    from src.organisations.models import MembershipRole
    from tests.organisations.support import headers_for, make_org

    from .support import API, VEHICLE

    today = local_today().isoformat()
    await w.vehicle(licence_until=today)
    other = await make_org(
        w.db, "Other", members=((w.owner, MembershipRole.OWNER),), apps=("fleet",)
    )
    response = await w.client.post(
        API + "/vehicles",
        headers=headers_for(w.owner, other.id),
        json=VEHICLE | {"licence_until": today},
    )
    assert response.status_code == 201
    first, second = sorted([w.org, other.id])
    process = reminders.remind

    async def fail_first(session: AsyncSession, org: str, now: datetime) -> int:
        count = await process(session, org, now)
        if org == first:
            raise RuntimeError("Interrupted")
        return count

    monkeypatch.setattr(reminders, "remind", fail_first)
    await reminders.sweep(w.db, utc_now())
    sent = set(
        await w.db.scalars(
            select(Notification.organisation_id).where(
                Notification.event_key == "fleet.licence_7"
            )
        )
    )
    assert sent == {second}
    monkeypatch.setattr(reminders, "remind", process)
    assert await reminders.sweep(w.db, utc_now()) > 0
    assert await reminders.sweep(w.db, utc_now()) == 0
