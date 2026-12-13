"""Keep a running Bookings subscription's extra-login quantity right (#2898).

Seats are the business's active staff logins (active memberships of any role, the
front desk included) minus one, never below 0. ``reconcile_bookings_seats`` runs from
the worker job ``sync_bookings_seats`` every 10 minutes, so a login change is on the
Stripe subscription shortly after it commits, and a Stripe failure is simply tried
again on the next run. It compares and writes the quantity, so it is idempotent: a
repeat run, or a run racing another, changes nothing once the quantity is right.

Logins are active memberships of active users (as the team roster counts). Only live paying subscriptions (``active`` or ``past_due``) with a Stripe subscription
id are touched. A subscription whose extra-login Stripe price id is not configured is
left alone. Every write states ``proration_behavior=create_prorations`` (the runbook only
says proration is off for the one-off move of old subscriptions). The database is not held while Stripe answers
(#2596). Logs carry the organisation and subscription ids and counts, never names or
email addresses.
"""

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Protocol

import sentry_sdk
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.organisations.models import Membership, MembershipStatus
from src.request_context import bind_organisation_id, reset_organisation_id

from . import bookings_pricing
from .app_subscriptions import price_key
from .config import billing_settings
from .models import AppSubscription, AppSubscriptionStatus

logger = logging.getLogger(__name__)

APP_KEY = "bookings"
_PAYING = (
    AppSubscriptionStatus.ACTIVE.value,
    AppSubscriptionStatus.PAST_DUE.value,
)


class SeatGateway(Protocol):
    """The one Stripe call the sync needs (``StripeGateway`` provides it)."""

    def sync_extra_login_quantity(
        self,
        *,
        stripe_subscription_id: str,
        price_id: str,
        quantity: int,
        base_price_id: str,
        base_amount_minor: int,
    ) -> bool: ...


@dataclass(frozen=True)
class SeatTarget:
    organisation_id: str
    stripe_subscription_id: str
    currency: str
    staff_logins: int


@dataclass(frozen=True)
class SeatSyncResult:
    checked: int = 0
    changed: int = 0
    failed: int = 0
    #: Subscriptions left alone because a Stripe price id is not configured.
    unconfigured: int = 0
    #: Subscriptions skipped this run while backing off after repeated failures.
    backed_off: int = 0


#: Consecutive failures per Stripe subscription id and the runs still to skip. Kept in
#: the worker process (no table): a restart simply tries everything again. After n
#: consecutive failures a subscription is skipped for ``min(2**n, MAX_SKIP_RUNS)``
#: runs (10 minutes each), so one permanently failing subscription does not fail
#: every run's retry of the others forever, yet is still retried and still logged.
MAX_SKIP_RUNS = 36
_failures: dict[str, int] = {}
_skip_runs: dict[str, int] = {}
#: Runs so far in this process: each run starts one subscription further along the
#: ordered list, so a run cut short never starves the same tail.
_run_count = {"runs": 0}


def extra_seats(staff_logins: int) -> int:
    """Billed seats: every login beyond the first, never below 0."""
    return max(staff_logins - 1, 0)


async def seat_targets(session: AsyncSession) -> list[SeatTarget]:
    """Every paying Bookings subscription with its organisation's active logins."""
    logins = (
        select(func.count(Membership.id))
        .join(User, User.id == Membership.user_id)
        .where(
            Membership.organisation_id == AppSubscription.organisation_id,
            Membership.status == MembershipStatus.ACTIVE.value,
            User.is_active.is_(True),
        )
        .scalar_subquery()
    )
    rows = await session.execute(
        select(
            AppSubscription.organisation_id,
            AppSubscription.stripe_subscription_id,
            AppSubscription.currency,
            logins,
        )
        .where(
            AppSubscription.app_key == APP_KEY,
            AppSubscription.plan_key == bookings_pricing.PLAN_KEY,
            AppSubscription.status.in_(_PAYING),
            AppSubscription.stripe_subscription_id.is_not(None),
        )
        .order_by(AppSubscription.created_at, AppSubscription.id)
    )
    return [
        SeatTarget(org_id, sub_id, currency, int(count))
        for org_id, sub_id, currency, count in rows.all()
        if sub_id is not None
    ]


async def sync_target(gateway: SeatGateway, target: SeatTarget) -> bool | None:
    """Bring one subscription to its seat count. True when Stripe was changed, False
    when it was already right, None when the extra-login price is not configured.
    A Stripe failure raises ``BillingProviderError``."""
    extra_key = price_key(bookings_pricing.EXTRA_LOGIN_PRICE_PLAN_KEY, target.currency)
    price_id = billing_settings.STRIPE_PRICES.get(extra_key)
    base_price_id = billing_settings.STRIPE_PRICES.get(
        price_key(bookings_pricing.PLAN_KEY, target.currency)
    )
    if not price_id or not base_price_id:
        return None
    if any(
        key != extra_key and value == price_id
        for key, value in billing_settings.STRIPE_PRICES.items()
    ):
        # The per-login item would be another plan's item (the base or Premium one):
        # writing it would set that item's quantity to the seat count.
        logger.error(
            "Seat sync misconfigured: the extra-login price id equals another"
            " configured price id",
            extra={"target_id": target.stripe_subscription_id},
        )
        return None
    return await run_in_threadpool(
        gateway.sync_extra_login_quantity,
        stripe_subscription_id=target.stripe_subscription_id,
        price_id=price_id,
        quantity=extra_seats(target.staff_logins),
        base_price_id=base_price_id,
        base_amount_minor=bookings_pricing.BASE_MONTHLY_MINOR,
    )


@contextmanager
def _organisation_log(organisation_id: str) -> Iterator[None]:
    """Stamp log lines with one organisation.

    The Sentry ``org_id`` tag goes on a throwaway isolation scope (``bind_organisation_id``
    tags the isolation scope, which ``new_scope`` would share), so it never leaks onto
    the run's final error."""
    with sentry_sdk.isolation_scope():
        token = bind_organisation_id(organisation_id)
        try:
            yield
        finally:
            reset_organisation_id(token)


async def reconcile_bookings_seats(
    session: AsyncSession, gateway: SeatGateway
) -> SeatSyncResult:
    """Sync every paying Bookings subscription. One failure is logged and does not stop
    the others; the caller treats ``failed > 0`` as a failed run so it is visible."""
    targets = await seat_targets(session)
    await session.rollback()  # no connection held while Stripe answers (#2596)
    checked = len(targets)
    if targets:
        start = _run_count["runs"] % len(targets)
        targets = targets[start:] + targets[:start]
    _run_count["runs"] += 1
    changed = failed = unconfigured = backed_off = 0
    for target in targets:
        key = target.stripe_subscription_id
        if _skip_runs.get(key, 0) > 0:
            _skip_runs[key] -= 1
            backed_off += 1
            continue
        try:
            outcome = await sync_target(gateway, target)
            if outcome is not None:
                # Stripe now carries this many logins: record it on the row (the
                # plan page reads it; the invite check does not, #3460). A database
                # error is this subscription's failure, not the run's.
                await session.execute(
                    update(AppSubscription)
                    .where(AppSubscription.stripe_subscription_id == key)
                    .values(bought_logins=max(target.staff_logins, 1))
                )
                await session.commit()
        except Exception:
            await session.rollback()
            failed += 1
            count = _failures.get(key, 0) + 1
            _failures[key] = count
            _skip_runs[key] = min(2**count, MAX_SKIP_RUNS)
            # The logging filter stamps every record with the bound organisation, so
            # the id is bound for the line as well as passed (a plain ``extra`` is overwritten
            # by "-" wherever the filter is installed).
            with _organisation_log(target.organisation_id):
                logger.exception(
                    "Bookings seat sync failed; retried after a pause",
                    extra={
                        "organisation_id": target.organisation_id,
                        "target_id": key,
                        "consecutive_failures": count,
                    },
                )
            continue
        _failures.pop(key, None)
        if outcome is None:
            unconfigured += 1
        elif outcome:
            changed += 1
            with _organisation_log(target.organisation_id):
                logger.info(
                    "Bookings seat quantity updated",
                    extra={
                        "organisation_id": target.organisation_id,
                        "target_id": key,
                        "seats": extra_seats(target.staff_logins),
                    },
                )
    return SeatSyncResult(
        checked=checked,
        changed=changed,
        failed=failed,
        unconfigured=unconfigured,
        backed_off=backed_off,
    )
