"""The Bookings price list: the one source of truth for what a business pays (#2898).

Owner decisions, 10 Dec 2026 (ADR-0065 amendment): XCD 20 a month, XCD 10 a month for
every staff login beyond the first (front-desk logins included), and a flat Premium
add-on of XCD 30 a month with 200 messages included, for new features only. All amounts are XCD minor units.
The web reads this through ``GET /billing/public/plans/bookings`` and never holds a
price of its own. The Stripe prices that charge these amounts are an owner action.
"""

from dataclasses import dataclass

CURRENCY = "XCD"
BASE_MONTHLY_MINOR = 2000
EXTRA_LOGIN_MONTHLY_MINOR = 1000
PREMIUM_MONTHLY_MINOR = 3000
PREMIUM_MESSAGES_INCLUDED = 200
MAX_STAFF_LOGINS = 100

#: The plan the price list belongs to, and the keys of its two extra Stripe prices in
#: ``BILLING_STRIPE_PRICES`` (``<key>:XCD``). The per-login price is charged as the
#: subscription item quantity (staff logins minus one), the Premium price as quantity 1.
PLAN_KEY = "bookings-monthly"
EXTRA_LOGIN_PRICE_PLAN_KEY = f"{PLAN_KEY}-extra-login"
PREMIUM_PRICE_PLAN_KEY = f"{PLAN_KEY}-premium"

#: What Premium unlocks, as stable keys the web can label. Only NEW features (owner,
#: 10 Dec): email reminders, brand colour and the waitlist stay in the base plan.
PREMIUM_FEATURES: tuple[str, ...] = (
    "text_whatsapp_reminders",
    "full_branding",
    "locations",
    "marketing",
)

#: The subset of ``PREMIUM_FEATURES`` that is built and gated. A feature joins this
#: tuple in the same change that makes its route or job call ``require_premium``; until
#: then the plan page words it as coming soon, so nobody buys Premium for nothing.
PREMIUM_FEATURES_AVAILABLE: tuple[str, ...] = ()


@dataclass(frozen=True)
class Quote:
    staff_logins: int
    extra_logins: int
    premium: bool
    base_minor: int
    extra_logins_minor: int
    premium_minor: int
    total_minor: int


def extra_logins(staff_logins: int) -> int:
    """Logins billed per seat: every one beyond the first (the owner's own is free)."""
    if staff_logins < 1:
        raise ValueError("A business has at least one staff login")
    return staff_logins - 1


def quote(*, staff_logins: int, premium: bool) -> Quote:
    extra = extra_logins(staff_logins)
    extra_minor = extra * EXTRA_LOGIN_MONTHLY_MINOR
    premium_minor = PREMIUM_MONTHLY_MINOR if premium else 0
    return Quote(
        staff_logins=staff_logins,
        extra_logins=extra,
        premium=premium,
        base_minor=BASE_MONTHLY_MINOR,
        extra_logins_minor=extra_minor,
        premium_minor=premium_minor,
        total_minor=BASE_MONTHLY_MINOR + extra_minor + premium_minor,
    )
