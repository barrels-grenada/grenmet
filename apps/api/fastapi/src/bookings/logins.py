"""Who may invite another staff login to a Bookings business (#3460).

Pay-as-you-grow: seats follow headcount (``billing.seat_sync`` bills every login beyond
the first), so a paying business is never capped. A new invitation is refused (402
``LOGINS_REQUIRED``) when the business has no paying subscription:

- ``active``: allowed, whatever the count. Stripe's ``trialing`` is stored as
  ``active`` (``app_subscriptions.STRIPE_STATUS``): a business that started a trial
  through Checkout has committed, so it counts as paying;
- ``past_due``: refused with reason ``past_due`` (fix payment first);
- no live subscription (a trial, or a lapsed one): the trial allows ``TRIAL_LOGINS``
  login, so a business already at that count is refused with reason
  ``subscription_required``.

Grandfathered: only a business whose ``bookings`` grant source is ``trial`` or
``subscription`` is checked; ``manual`` grants (staff-set, every business that existed
before sign-up) and non-Bookings organisations are never refused, and nobody already a
member is removed. An invitation for the ``owner`` role is exempt only while the business has no
active owner (a replacement after the last one left); with an owner it is counted
like any other login. The check runs from ``organisations.members.invite`` through
``product_hooks.guard_invitations`` (organisations imports no Bookings code), and
again from ``accept_invitation``, so an invitation issued while paying cannot be
redeemed after a cancel or past_due. Read-only.
"""

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.billing.models import AppSubscription, AppSubscriptionStatus
from src.organisations import product_hooks
from src.organisations.models import (
    EntitlementSource,
    Invitation,
    Membership,
    MembershipRole,
    MembershipStatus,
    OrganisationApp,
)
from src.utils.datetime import utc_now

from .exceptions import LoginsRequiredError

APP_KEY = "bookings"
#: Logins a business has before it pays: the owner.
TRIAL_LOGINS = 1
_CHECKED_SOURCES = (
    EntitlementSource.TRIAL.value,
    EntitlementSource.SUBSCRIPTION.value,
)
REASON_PAST_DUE = "past_due"
REASON_SUBSCRIPTION_REQUIRED = "subscription_required"


def refusal_reason(*, statuses: set[str], logins: int) -> str | None:
    """The reason a new invitation is refused, or None. Pure."""
    if AppSubscriptionStatus.ACTIVE.value in statuses:
        return None
    if AppSubscriptionStatus.PAST_DUE.value in statuses:
        return REASON_PAST_DUE
    if logins >= TRIAL_LOGINS:
        return REASON_SUBSCRIPTION_REQUIRED
    return None


async def _has_active_owner(session: AsyncSession, organisation_id: str) -> bool:
    found = await session.scalar(
        select(Membership.id)
        .join(User, User.id == Membership.user_id)
        .where(
            Membership.organisation_id == organisation_id,
            Membership.role == MembershipRole.OWNER.value,
            Membership.status == MembershipStatus.ACTIVE.value,
            User.is_active.is_(True),
        )
        .limit(1)
    )
    return found is not None


async def require_login_slot(
    session: AsyncSession, organisation_id: str, role: str
) -> None:
    """Raise ``LoginsRequiredError`` when a new invitation (or its acceptance) is not
    allowed. An owner-role invitation is exempt only while the business has no active
    owner (a replacement after the last owner left); otherwise it is counted like any
    other login."""
    if role == MembershipRole.OWNER.value and not await _has_active_owner(
        session, organisation_id
    ):
        return
    source = await session.scalar(
        select(OrganisationApp.source).where(
            OrganisationApp.organisation_id == organisation_id,
            OrganisationApp.app_key == APP_KEY,
            OrganisationApp.enabled.is_(True),
        )
    )
    if source not in _CHECKED_SOURCES:
        return
    statuses = set(
        (
            await session.scalars(
                select(AppSubscription.status).where(
                    AppSubscription.organisation_id == organisation_id,
                    AppSubscription.app_key == APP_KEY,
                )
            )
        ).all()
    )
    members = await session.scalar(
        select(func.count(Membership.id))
        .join(User, User.id == Membership.user_id)
        .where(
            Membership.organisation_id == organisation_id,
            Membership.status == MembershipStatus.ACTIVE.value,
            User.is_active.is_(True),
        )
    )
    pending = await session.scalar(
        select(func.count(Invitation.id)).where(
            Invitation.organisation_id == organisation_id,
            Invitation.accepted_at.is_(None),
            Invitation.revoked_at.is_(None),
            Invitation.expires_at > utc_now(),
        )
    )
    reason = refusal_reason(statuses=statuses, logins=(members or 0) + (pending or 0))
    if reason is not None:
        raise LoginsRequiredError(reason)


def register() -> None:
    product_hooks.guard_invitations(APP_KEY, require_login_slot)
