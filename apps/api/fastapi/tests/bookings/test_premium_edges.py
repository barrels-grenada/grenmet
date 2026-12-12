"""Edges of the Bookings Premium gate (#2898, #3536): another organisation, another
app, a newer live row beside an old canceled one, and non-paying statuses. A trial
is stored as an active row (the table has no trialing status), so it is not a case here."""

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.billing.models import AppSubscription, Plan, PlanPrice
from src.bookings.premium import has_premium
from tests.organisations.support import make_org

PLAN = "bookings-monthly"


async def _ensure_plan(db: AsyncSession) -> None:
    if await db.get(Plan, PLAN) is None:
        db.add(
            Plan(
                key=PLAN,
                app_key="bookings",
                interval="month",
                active=True,
                name="Bookings monthly",
            )
        )
        db.add(PlanPrice(plan_key=PLAN, currency="XCD", amount_minor=2000))
        await db.flush()


async def _row(
    db: AsyncSession,
    organisation_id: str,
    *,
    status: str,
    premium: bool,
    app_key: str = "bookings",
) -> None:
    await _ensure_plan(db)
    db.add(
        AppSubscription(
            organisation_id=organisation_id,
            plan_key=PLAN,
            app_key=app_key,
            channel="stripe",
            currency="XCD",
            status=status,
            premium=premium,
        )
    )
    await db.commit()


async def test_premium_belongs_to_the_organisation_that_holds_it(
    db_async: AsyncSession,
) -> None:
    holder = await make_org(db_async, "Holder Co")
    other = await make_org(db_async, "Other Co")
    await _row(db_async, str(holder.id), status="active", premium=True)
    await _row(db_async, str(other.id), status="active", premium=False)
    assert await has_premium(db_async, str(holder.id)) is True
    assert await has_premium(db_async, str(other.id)) is False


async def test_a_premium_row_of_another_app_does_not_grant_bookings_premium(
    db_async: AsyncSession,
) -> None:
    org = await make_org(db_async, "Events Only Co")
    await _row(db_async, str(org.id), status="active", premium=True, app_key="events")
    assert await has_premium(db_async, str(org.id)) is False


async def test_a_newer_live_row_decides_even_beside_an_old_canceled_premium_row(
    db_async: AsyncSession,
) -> None:
    org = await make_org(db_async, "Re-subscribed Co")
    await _row(db_async, str(org.id), status="canceled", premium=True)
    assert await has_premium(db_async, str(org.id)) is False
    await _row(db_async, str(org.id), status="active", premium=True)
    assert await has_premium(db_async, str(org.id)) is True


@pytest.mark.parametrize("status", ["canceled", "unpaid", "incomplete"])
async def test_no_live_paying_row_means_no_premium_whatever_the_flag(
    db_async: AsyncSession, status: str
) -> None:
    org = await make_org(db_async, f"Edge {status}")
    await _row(db_async, str(org.id), status=status, premium=True)
    assert await has_premium(db_async, str(org.id)) is False
