"""The Bookings Premium entitlement (#2898).

Premium (XCD 30 a month) covers only the NEW features in
``billing.bookings_pricing.PREMIUM_FEATURES``: text and WhatsApp reminders, full
branding, multiple locations and marketing. Email reminders, brand colour and the
waitlist stay in the base plan and must never call ``require_premium``.

A business has Premium while a live paying app subscription (``active`` or
``past_due``, the same states ``paused`` treats as paying) carries the add-on; the flag
is written from Stripe's subscription events. ``require_premium`` is what a Premium
feature's route or job calls first: it answers 402 ``PREMIUM_REQUIRED`` naming the
feature. Read-only: commits are the caller's.
"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.billing.bookings_pricing import PREMIUM_FEATURES
from src.billing.models import AppSubscription, AppSubscriptionStatus

from .exceptions import PremiumRequiredError

APP_KEY = "bookings"
_PAYING = (
    AppSubscriptionStatus.ACTIVE.value,
    AppSubscriptionStatus.PAST_DUE.value,
)


async def has_premium(session: AsyncSession, organisation_id: str) -> bool:
    found = await session.scalar(
        select(AppSubscription.id)
        .where(
            AppSubscription.organisation_id == organisation_id,
            AppSubscription.app_key == APP_KEY,
            AppSubscription.status.in_(_PAYING),
            AppSubscription.premium.is_(True),
        )
        .limit(1)
    )
    return found is not None


async def require_premium(
    session: AsyncSession, organisation_id: str, feature: str
) -> None:
    """Raise ``PremiumRequiredError`` unless the business has Premium. ``feature`` must
    be one of ``PREMIUM_FEATURES``: a base-plan feature is a programming error."""
    if feature not in PREMIUM_FEATURES:
        raise ValueError(f"{feature!r} is not a Premium feature")
    if not await has_premium(session, organisation_id):
        raise PremiumRequiredError(feature)
