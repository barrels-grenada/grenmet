"""The Bookings Premium entitlement (#2898): only a paying Premium subscription."""

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.billing.bookings_pricing import PREMIUM_FEATURES
from src.billing.models import AppSubscription, Plan, PlanPrice
from src.bookings.exceptions import PremiumRequiredError
from src.bookings.premium import has_premium, require_premium
from tests.organisations.support import make_org

PLAN = "bookings-monthly"


async def _org_id(db: AsyncSession) -> str:
    org = await make_org(db, "Premium Co")
    return str(org.id)


async def _subscription(
    db: AsyncSession, organisation_id: str, *, status: str, premium: bool
) -> None:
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
    db.add(
        AppSubscription(
            organisation_id=organisation_id,
            plan_key=PLAN,
            app_key="bookings",
            channel="stripe",
            currency="XCD",
            status=status,
            premium=premium,
        )
    )
    await db.commit()


@pytest.mark.parametrize(
    ("status", "premium", "expected"),
    [
        ("active", True, True),
        ("past_due", True, True),
        ("active", False, False),
        ("incomplete", True, False),
        ("canceled", True, False),
        ("unpaid", True, False),
    ],
)
async def test_premium_needs_a_paying_premium_subscription(
    db_async: AsyncSession, status: str, premium: bool, expected: bool
) -> None:
    org_id = await _org_id(db_async)
    await _subscription(db_async, org_id, status=status, premium=premium)
    assert await has_premium(db_async, org_id) is expected


async def test_no_subscription_is_not_premium(db_async: AsyncSession) -> None:
    assert await has_premium(db_async, await _org_id(db_async)) is False


async def test_require_premium_answers_402_naming_the_feature(
    db_async: AsyncSession,
) -> None:
    org_id = await _org_id(db_async)
    with pytest.raises(PremiumRequiredError) as caught:
        await require_premium(db_async, org_id, "marketing")
    assert caught.value.status_code == 402
    assert caught.value.extra["code"] == "PREMIUM_REQUIRED"
    assert caught.value.extra["feature"] == "marketing"


@pytest.mark.parametrize("feature", PREMIUM_FEATURES)
async def test_require_premium_passes_for_premium(
    db_async: AsyncSession, feature: str
) -> None:
    org_id = await _org_id(db_async)
    await _subscription(db_async, org_id, status="active", premium=True)
    await require_premium(db_async, org_id, feature)


@pytest.mark.parametrize("feature", ["email_reminders", "brand_colour", "waitlist"])
async def test_base_plan_features_are_never_gated(
    db_async: AsyncSession, feature: str
) -> None:
    with pytest.raises(ValueError, match="not a Premium feature"):
        await require_premium(db_async, await _org_id(db_async), feature)
