"""The sample log, incidents, stores and shop: added once, and nobody is told."""

from collections.abc import Awaitable, Callable
from contextlib import nullcontext
from datetime import timedelta

import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from scripts import seed_sample
from scripts.sample_data import common, ops, people, shop, stores
from src import outbox
from src.commerce import service as commerce
from src.commerce.models import Product, Sale
from src.incidents.models import Incident, IncidentStatus
from src.notifications import service as notification_service
from src.notifications.models import Notification, OutboundEmail
from src.opslog import service as opslog
from src.opslog.models import OpsLog, OpsLogEntry
from src.organisations import service as organisations
from src.organisations.models import (
    Membership,
    MembershipRole,
    PlatformOrganisation,
)
from src.outbox import Outbox
from src.salesbus import service as salesbus
from src.salesbus.models import SalesbusRoute, SalesbusRun, SalesbusVisit
from src.staff.models import Department
from src.stores import service as stores_service
from src.stores.models import (
    Requisition,
    RequisitionLine,
    RequisitionStatus,
    StockLevel,
    StockMovement,
    StoreItem,
    StoreLocation,
)
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, local_today
from tests.factories import make_user

type Seed = Callable[[AsyncSession, common.SeedResult], Awaitable[None]]

ROWS = (
    OpsLog,
    OpsLogEntry,
    Incident,
    StoreItem,
    StockMovement,
    Requisition,
    PlatformOrganisation,
    Product,
    Sale,
    SalesbusRun,
    SalesbusVisit,
)


@pytest.fixture(autouse=True)
async def department(db_async: AsyncSession) -> None:
    db_async.add(
        Department(
            organisation_id=people.ORGANISATION_ID,
            id=people.DEPARTMENT_ID,
            code=people.DEPARTMENT_ID,
            name=people.DEPARTMENT_NAME,
        )
    )
    await db_async.commit()


async def load(db: AsyncSession, seed: Seed) -> common.SeedResult:
    result = common.SeedResult()
    common.forbid_outgoing(db)
    await seed(db, result)
    return result


async def counts(db: AsyncSession) -> dict[str, int]:
    return {
        model.__name__: await db.scalar(select(func.count()).select_from(model)) or 0
        for model in ROWS
    }


@pytest.mark.parametrize("seed", [ops.seed, stores.seed, shop.seed])
async def test_a_second_run_adds_nothing_and_nobody_is_told(
    db_async: AsyncSession, seed: Seed
) -> None:
    before = await counts(db_async)
    first = await load(db_async, seed)
    after = await counts(db_async)
    assert first.created
    assert first.skipped == []
    assert after != before
    second = await load(db_async, seed)
    assert (second.created, second.skipped) == ([], [])
    assert await counts(db_async) == after
    for model in (Outbox, OutboundEmail, Notification):
        assert await db_async.scalar(select(func.count()).select_from(model)) == 0


async def test_the_sample_log_never_receives_what_other_modules_post(
    db_async: AsyncSession,
) -> None:
    await load(db_async, ops.seed)
    receiver = await opslog.receiving_log(
        db_async, organisation_id=ops.ORGANISATION_ID, log_id=None
    )
    assert receiver is None


@pytest.mark.parametrize(
    "change", [{"automatic_entries": True}, {"description": "The log of a tester"}]
)
async def test_a_log_that_is_not_the_samples_own_is_left_alone(
    db_async: AsyncSession, change: dict[str, object]
) -> None:
    db_async.add(
        OpsLog(
            **{
                "organisation_id": ops.ORGANISATION_ID,
                "name": ops.LOG_NAME,
                "description": ops.LOG_DESCRIPTION,
                "automatic_entries": False,
                **change,
            }
        )
    )
    await db_async.commit()
    result = await load(db_async, ops.seed)
    assert [line.split(":")[0] for line in result.skipped] == ["log"]
    assert (await counts(db_async))["OpsLogEntry"] == 0


async def test_every_line_of_the_log_and_incidents_says_sample(
    db_async: AsyncSession,
) -> None:
    await load(db_async, ops.seed)
    texts = [
        *await db_async.scalars(select(OpsLogEntry.text)),
        *await db_async.scalars(select(Incident.title)),
        *await db_async.scalars(select(Incident.summary)),
    ]
    assert texts
    assert all(text and text.startswith(ops.MARK) for text in texts)
    states = list(await db_async.scalars(select(Incident.status)))
    assert sorted(states) == sorted(
        [
            IncidentStatus.CLOSED.value,
            IncidentStatus.OPEN.value,
            IncidentStatus.OPEN.value,
            IncidentStatus.DRAFT.value,
        ]
    )


async def test_a_later_run_fills_the_log_up_to_today(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await load(db_async, ops.seed)
    today = local_today(GRENADA)
    monkeypatch.setattr(ops, "local_today", lambda _zone: today + timedelta(days=2))
    monkeypatch.setattr(ops, "utc_now", lambda: utc_now() + timedelta(days=3))
    later = await load(db_async, ops.seed)
    assert any(str(today + timedelta(days=2)) in line for line in later.created)
    assert not any(line.startswith("incident") for line in later.created)


async def test_the_requisitions_are_in_every_state_but_cancelled(
    db_async: AsyncSession,
) -> None:
    await load(db_async, stores.seed)
    found = await db_async.execute(select(Requisition.purpose, Requisition.status))
    assert dict(found.tuples().all()) == {
        purpose: end for purpose, end, _ in stores.REQUISITIONS
    }
    assert set(await db_async.scalars(select(Requisition.department_id))) == {
        people.DEPARTMENT_ID
    }
    assert min(await db_async.scalars(select(StockLevel.quantity))) > 0


@pytest.mark.parametrize(
    "step", ["approve_requisition", "deliver_requisition", "reject_requisition"]
)
async def test_a_requisition_left_half_way_is_finished(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, step: str
) -> None:
    async def stop(*_args: object) -> None:
        raise RuntimeError("stopped")

    with monkeypatch.context() as patch:
        patch.setattr(stores_service, step, stop)
        with pytest.raises(RuntimeError, match="stopped"):
            await load(db_async, stores.seed)
    result = await load(db_async, stores.seed)
    assert any(line.endswith("(finished)") for line in result.created)
    rows = await db_async.execute(select(Requisition.purpose, Requisition.status))
    states = dict(rows.tuples().all())
    assert states == {purpose: end for purpose, end, _ in stores.REQUISITIONS}


async def test_a_room_with_the_code_of_a_sample_item_is_no_clash(
    db_async: AsyncSession,
) -> None:
    db_async.add(
        StoreLocation(
            organisation_id=people.ORGANISATION_ID, code="SAMPLE-PENS", name="Pen room"
        )
    )
    await db_async.commit()
    await stores.check(db_async)


async def test_a_code_or_business_of_somebody_else_is_refused(
    db_async: AsyncSession,
) -> None:
    db_async.add(
        StoreItem(
            organisation_id=people.ORGANISATION_ID,
            sku="Sample-Pens",
            name="Pens for the desk",
            category="Office",
            unit="box",
        )
    )
    db_async.add(
        PlatformOrganisation(
            id="org_other", name="Another shop", slug=shop.SLUG, kind="business"
        )
    )
    await db_async.commit()
    before = await counts(db_async)
    for only, message in (("stores", "Pens for the desk"), ("shop", "Another shop")):
        with pytest.raises(common.SampleSeedRefusedError, match=message):
            await seed_sample.run(apply=True, only=[only])
    assert await counts(db_async) == before


async def test_stores_need_the_sample_department(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(stores, "DEPARTMENT_ID", "nowhere")
    result = await load(db_async, stores.seed)
    assert result.created == []
    assert "people" in result.skipped[0]


async def test_the_shop_is_a_business_of_its_own_that_nobody_can_open(
    db_async: AsyncSession,
) -> None:
    await load(db_async, shop.seed)
    for model in (Product, Sale, SalesbusRun):
        owners = set(await db_async.scalars(select(model.organisation_id)))
        assert owners == {shop.ORGANISATION_ID}
    members = select(Membership.id).where(
        Membership.organisation_id == shop.ORGANISATION_ID
    )
    assert await db_async.scalar(members) is None


async def test_a_tester_who_is_added_sees_the_shop_in_both_apps(
    db_async: AsyncSession,
) -> None:
    await load(db_async, shop.seed)
    tester = await make_user(db_async)
    await organisations.add_member(
        db_async,
        organisation_id=shop.ORGANISATION_ID,
        user_id=tester.id,
        role=MembershipRole.MEMBER,
    )
    await db_async.commit()

    async def seen(app_key: str) -> list[str]:
        rows = await commerce.list_my_organisations(
            db_async, user_id=tester.id, app_key=app_key
        )
        return [organisation.id for organisation, _role in rows]

    assert await seen("shopkeeper") == [shop.ORGANISATION_ID]
    assert await seen("salesbus") == [shop.ORGANISATION_ID]

    # The other route already has today's run, by the invented shopkeeper.
    free = await db_async.scalar(
        select(SalesbusRoute.id).where(SalesbusRoute.name == shop.FREE_ROUTE)
    )
    assert free is not None
    run, created = await salesbus.start_run(
        db_async,
        organisation_id=shop.ORGANISATION_ID,
        actor_id=tester.id,
        route_id=free,
    )
    assert created
    assert len(run.stops) == len(shop.STOPS)

    # An app that an admin switches off stays off.
    await organisations.set_app_enabled(
        db_async,
        organisation_id=shop.ORGANISATION_ID,
        app_key="salesbus",
        enabled=False,
    )
    await db_async.commit()
    await load(db_async, shop.seed)
    assert await seen("salesbus") == []


async def test_a_requisition_of_somebody_else_is_left_alone(
    db_async: AsyncSession,
) -> None:
    """One with the same purpose, and a sample one whose lines were changed."""
    await load(db_async, stores.seed)
    [copied, changed] = [
        purpose
        for purpose, end, _ in stores.REQUISITIONS
        if end in ("DELIVERED", "REJECTED")
    ][:2]
    tester = await make_user(db_async)
    waiting = {"status": RequisitionStatus.SUBMITTED, "decided_by_user_id": None}
    await db_async.execute(
        update(Requisition)
        .where(Requisition.purpose == copied)
        .values(requester_user_id=tester.id, **waiting)
    )
    line = select(Requisition.id).where(Requisition.purpose == changed)
    await db_async.execute(
        update(RequisitionLine)
        .where(RequisitionLine.requisition_id.in_(line))
        .values(requested_quantity=RequisitionLine.requested_quantity + 1)
    )
    await db_async.execute(
        update(Requisition).where(Requisition.purpose == changed).values(**waiting)
    )
    await db_async.commit()

    result = await load(db_async, stores.seed)

    assert result.skipped == [f"{changed}: somebody changed its lines"]
    left = await db_async.scalars(
        select(Requisition.purpose).where(
            Requisition.status == RequisitionStatus.SUBMITTED,
            Requisition.purpose.in_([copied, changed]),
        )
    )
    assert sorted(p or "" for p in left) == sorted([copied, changed])


@pytest.mark.parametrize("fails", [False, True])
def test_queueing_works_again_after_the_block(fails: bool) -> None:
    notify, enqueue = notification_service.notify, outbox.enqueue
    with (
        pytest.raises(RuntimeError, match="stopped") if fails else nullcontext(),
        common.nothing_queued(),
    ):
        assert notification_service.notify is not notify
        assert outbox.enqueue is not enqueue
        if fails:
            raise RuntimeError("stopped")
    assert notification_service.notify is notify
    assert outbox.enqueue is enqueue
