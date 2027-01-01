"""Server sources through the registered daily rollup."""

import uuid
from datetime import date, datetime, time, timedelta

import pytest
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.analytics import service
from src.analytics.models import DailyCount
from src.auth import onboarding
from src.auth.models import User
from src.events.models import Listing, Order, Organiser, Rsvp
from src.organisations.models import PlatformOrganisation, PublicSite
from src.organisations.service import BARRELS_ORGANISATION_ID
from tests.organisations.support import make_org

pytestmark = pytest.mark.asyncio
DAY = date(2026, 12, 10)
START = datetime.combine(DAY, time.min)
NEXT = START + timedelta(days=1)


async def listing_for(db: AsyncSession, org_id: str | None) -> Listing:
    organiser = Organiser(slug=uuid.uuid4().hex, name="Test", organisation_id=org_id)
    db.add(organiser)
    await db.flush()
    listing = Listing(
        slug=uuid.uuid4().hex,
        title="Test",
        parish="st-george",
        venue="Test",
        starts_at=NEXT,
        ends_at=NEXT + timedelta(hours=1),
        admission="free",
        organiser_id=organiser.id,
    )
    db.add(listing)
    await db.flush()
    return listing


def account(
    created_at: datetime, *, pending: bool = False, verified: bool = False
) -> User:
    key = uuid.uuid4().hex
    return User(
        email=f"{key}@example.test",
        username=key,
        first_name="Test",
        last_name="Account",
        hashed_password="unused",
        created_at=created_at,
        registration_pending=pending,
        email_verified_at=created_at if verified else None,
    )


async def cells(db: AsyncSession) -> dict[tuple[date, str, str, str], int]:
    rows = (
        await db.scalars(
            select(DailyCount).where(DailyCount.app.in_(("events", "account")))
        )
    ).all()
    assert all(
        row.source == "server" and row.dimension_name == row.dimension_value == ""
        for row in rows
    )
    return {
        (row.day, row.organisation_id, row.app, row.event): row.count for row in rows
    }


async def test_event_orders_and_rsvps(db_async: AsyncSession) -> None:
    first = await make_org(db_async, "First business")
    second = await make_org(db_async, "Second business")
    listing = await listing_for(db_async, first.id)
    other = await listing_for(db_async, second.id)
    legacy = await listing_for(db_async, None)
    last = NEXT - timedelta(microseconds=1)
    db_async.add_all(
        [
            Order(user_id=uuid.uuid4(), listing_id=listing.id, created_at=START),
            Order(
                user_id=uuid.uuid4(),
                listing_id=listing.id,
                created_at=START - timedelta(microseconds=1),
            ),
            Order(user_id=uuid.uuid4(), listing_id=listing.id, created_at=NEXT),
            Order(
                listing_id=listing.id,
                created_at=last,
                channel="outlet",
                payment_method="cash_outlet",
                total_minor=100,
                collected_minor=100,
            ),
            Order(
                user_id=uuid.uuid4(),
                listing_id=listing.id,
                created_at=last,
                paid_at=NEXT,
                payment_method="online",
                total_minor=100,
                collected_minor=100,
            ),
            Order(
                user_id=uuid.uuid4(),
                listing_id=listing.id,
                created_at=START,
                paid_at=last,
                status="refunded",
                payment_method="online",
                total_minor=100,
                collected_minor=100,
                refunded_minor=100,
            ),
            Order(
                user_id=uuid.uuid4(),
                listing_id=listing.id,
                created_at=START,
                status="pending_payment",
                payment_method="online",
                total_minor=100,
            ),
            Order(
                user_id=uuid.uuid4(),
                listing_id=listing.id,
                created_at=START,
                status="expired",
                payment_method="online",
                total_minor=100,
            ),
            Order(
                user_id=uuid.uuid4(),
                listing_id=listing.id,
                created_at=START,
                paid_at=NEXT,
                status="expired",
                payment_method="online",
                total_minor=100,
                collected_minor=100,
                refunded_minor=100,
            ),
            Order(user_id=uuid.uuid4(), listing_id=other.id, created_at=START),
            Order(user_id=uuid.uuid4(), listing_id=legacy.id, created_at=START),
            Rsvp(listing_id=listing.id, user_id=uuid.uuid4(), created_at=START),
            Rsvp(listing_id=listing.id, user_id=uuid.uuid4(), created_at=NEXT),
            Rsvp(listing_id=legacy.id, user_id=uuid.uuid4(), created_at=last),
        ]
    )
    await db_async.flush()
    expected = {
        (DAY, first.id, "events", "order_completed"): 3,
        (NEXT.date(), first.id, "events", "order_completed"): 2,
        (DAY, first.id, "events", "rsvp_created"): 1,
        (NEXT.date(), first.id, "events", "rsvp_created"): 1,
        (DAY, second.id, "events", "order_completed"): 1,
        (DAY, BARRELS_ORGANISATION_ID, "events", "order_completed"): 1,
        (DAY, BARRELS_ORGANISATION_ID, "events", "rsvp_created"): 1,
    }
    for _ in range(2):
        await service.rollup_recent(db_async, today=NEXT.date() + timedelta(days=1))
        assert await cells(db_async) == expected
    dashboard = await service.dashboard(
        db_async, organisation_id=first.id, start=DAY, end=NEXT.date()
    )
    assert {item.event for item in dashboard} == {"order_completed", "rsvp_created"}
    assert all(
        item.total == 0 and item.days == [(DAY, None), (NEXT.date(), None)]
        for item in dashboard
    )


async def test_completed_accounts_by_creation_day(db_async: AsyncSession) -> None:
    staff_created = account(START, verified=True)
    db_async.add_all(
        [
            account(START),
            account(START, pending=True, verified=True),
            account(START, pending=True),
            account(START - timedelta(microseconds=1), verified=True),
            account(NEXT, pending=True, verified=True),
            staff_created,
        ]
    )
    await db_async.flush()
    actor_id = await db_async.scalar(select(User.id).where(User.is_superuser))
    assert actor_id is not None
    await onboarding.record(db_async, actor_id, staff_created.id, "created")
    await db_async.flush()
    await service.rollup_recent(db_async, today=NEXT.date() + timedelta(days=1))
    assert await cells(db_async) == {
        (DAY, BARRELS_ORGANISATION_ID, "account", "sign_up_completed"): 2,
        (NEXT.date(), BARRELS_ORGANISATION_ID, "account", "sign_up_completed"): 1,
    }
    dashboard = await service.dashboard(
        db_async, organisation_id=BARRELS_ORGANISATION_ID, start=DAY, end=NEXT.date()
    )
    assert [(item.event, item.total, item.days) for item in dashboard] == [
        ("sign_up_completed", 0, [(DAY, None), (NEXT.date(), None)])
    ]


async def test_missing_organisation_does_not_stop_rollup(
    db_async: AsyncSession,
) -> None:
    await db_async.execute(
        delete(PublicSite).where(PublicSite.organisation_id == BARRELS_ORGANISATION_ID)
    )
    await db_async.execute(
        delete(PlatformOrganisation).where(
            PlatformOrganisation.id == BARRELS_ORGANISATION_ID
        )
    )
    business = await make_org(db_async, "Existing business")
    linked = await listing_for(db_async, business.id)
    legacy = await listing_for(db_async, None)
    orphaned = await listing_for(db_async, "missing-business")
    db_async.add_all(
        [
            account(START),
            Order(user_id=uuid.uuid4(), listing_id=linked.id, created_at=START),
            Order(user_id=uuid.uuid4(), listing_id=legacy.id, created_at=START),
            Rsvp(listing_id=legacy.id, user_id=uuid.uuid4(), created_at=START),
            Order(user_id=uuid.uuid4(), listing_id=orphaned.id, created_at=START),
        ]
    )
    await db_async.flush()
    await service.rollup_recent(db_async, today=NEXT.date())
    assert await cells(db_async) == {
        (DAY, business.id, "events", "order_completed"): 1,
    }
