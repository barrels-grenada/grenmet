"""The sample log, incidents, stores and shop: added once, and nobody is told."""

from collections.abc import Awaitable, Callable
from datetime import timedelta

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from scripts import seed_sample
from scripts.sample_data import common, ops, people, shop, stores
from src import outbox
from src.commerce.models import Product, Sale
from src.incidents.models import Incident, IncidentStatus
from src.notifications import service as notification_service
from src.notifications.models import Notification, OutboundEmail
from src.opslog import service as opslog
from src.opslog.models import OpsLog, OpsLogEntry
from src.organisations.models import Membership, PlatformOrganisation
from src.outbox import Outbox
from src.salesbus.models import SalesbusRun, SalesbusVisit
from src.staff.models import Department
from src.stores import service as stores_service
from src.stores.models import Requisition, StockLevel, StockMovement, StoreItem
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, local_today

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


async def test_a_code_or_business_of_somebody_else_is_refused(
    db_async: AsyncSession,
) -> None:
    db_async.add(
        StoreItem(
            organisation_id=people.ORGANISATION_ID,
            sku="SAMPLE-PENS",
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


def test_queueing_works_again_after_the_block() -> None:
    before = (notification_service.notify, outbox.enqueue)
    with common.nothing_queued():
        assert (notification_service.notify, outbox.enqueue) != before
    assert (notification_service.notify, outbox.enqueue) == before
