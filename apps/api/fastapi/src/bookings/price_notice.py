"""Send the Bookings price-change notice (#2898; owner-triggered, dry run by default).

Who gets it: each active owner of a business with a paying Bookings subscription
(Stripe subscription id set; ``active``, ``past_due`` or ``unpaid``), the
subscriptions the owner will move to the new prices. The mail is the React Email
template ``bookings-price-notice``, filled from ``src/billing/bookings_pricing.py``,
the business's active staff logins (as the seat sync counts them) and the old flat
price. It is queued on the outbox once per owner and first-invoice date, so a repeat
run sends nothing new. Suppressed addresses are skipped and listed. Only subscriptions
still on the old flat price (no bought logins recorded, no Premium) are mailed; any
other is skipped and listed to contact directly, so no letter states a wrong figure.
Addresses are masked in the output unless ``--show-emails``. A send is refused when
notices were already queued for another first-invoice date, unless ``--force-new-date``.

A send is refused unless the first invoice is at least 14 days away and the React
renderer (``EMAIL_RENDER_URL``) and the studio address (``BOOKINGS_APP_URL``) are set:
this template has no Jinja fallback. Nothing runs it automatically. From
``apps/api/fastapi``:

    python -m src.bookings.price_notice --first-invoice-date 2027-01-15 \
        --sender-first-name <name> --postal-address "<address>"          # dry run
    ... the same ... --send                                              # owner-approved

Steps: ``docs/operations/bookings-pricing-runbook.md``.
"""

import argparse
import asyncio
import sys
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.billing import bookings_pricing
from src.billing.models import AppSubscription, AppSubscriptionStatus
from src.email_config import email_settings
from src.notifications.models import OutboundEmail
from src.notifications.service import enqueue_email_once, is_suppressed
from src.organisations.models import (
    Membership,
    MembershipRole,
    MembershipStatus,
    PlatformOrganisation,
)

from .billing_hooks import studio_plan_page

TEMPLATE = "bookings-price-notice"
#: What every Bookings business paid before #2898 (the old flat plan price).
PREVIOUS_FLAT_MONTHLY_MINOR = 3000
#: When checkout began selling the new prices (commit 1134168d4, 2026-12-10 20:00
#: -04:00 = 2026-12-11 00:00 UTC; the price list landed 2026-12-10 17:58 -04:00).
#: The cutoff is the start of 2026-12-10 UTC, a day early on purpose. A subscription
#: created from then on may carry the new items or Premium without ``bought_logins``
#: (it was only recorded from df716195f, 2026-12-11), so it is never mailed a figure.
#: Naive UTC, like ``created_at``.
NEW_PRICES_LAUNCHED = datetime(2026, 12, 10, tzinfo=UTC).replace(tzinfo=None)
NOTICE_DAYS = 14
COMPANY_NAME = "Barrels Grenada"
_NOTIFIED_STATUSES = (
    AppSubscriptionStatus.ACTIVE.value,
    AppSubscriptionStatus.PAST_DUE.value,
    AppSubscriptionStatus.UNPAID.value,
)


class NoticeRefusedError(Exception):
    """A send that must not go ahead; nothing was queued."""


@dataclass(frozen=True)
class NoticeOptions:
    first_invoice_date: date
    sender_first_name: str
    postal_address: str
    today: date = field(default_factory=date.today)


@dataclass(frozen=True)
class Recipient:
    organisation_id: str
    business_name: str
    slug: str
    user_id: str
    email: str
    first_name: str
    staff_logins: int
    #: From the subscription: set once it was bought or synced on the new items.
    bought_logins: int | None = None
    premium: bool = False
    created_at: datetime | None = None

    @property
    def on_old_flat_price(self) -> bool:
        """True for a subscription still on the single flat XCD 30 item: no bought
        logins recorded, no Premium and created before the new prices launched. Only
        these get the notice, because only for them are both figures in the letter
        known to be right. A newer row with no bought logins is unknown, not old."""
        return (
            self.bought_logins is None
            and not self.premium
            and self.created_at is not None
            and self.created_at < NEW_PRICES_LAUNCHED
        )

    @property
    def previous_minor(self) -> int:
        return PREVIOUS_FLAT_MONTHLY_MINOR

    @property
    def new_minor(self) -> int:
        return bookings_pricing.quote(
            staff_logins=max(self.staff_logins, 1), premium=False
        ).total_minor


@dataclass
class NoticeReport:
    sent: bool
    recipients: list[Recipient]
    suppressed: list[Recipient] = field(default_factory=list)
    #: On the new items or Premium already: the letter's figures would be wrong, so
    #: they are never mailed and are listed to contact directly.
    skipped: list[Recipient] = field(default_factory=list)
    queued: int = 0


def mask_email(email: str) -> str:
    """``a***@example.com``: enough to check a list without printing the address."""
    local, _, domain = email.partition("@")
    return f"{local[:1]}***@{domain}" if domain else "***"


def format_day(day: date) -> str:
    """``15 January 2027``, as the notice shows it."""
    return f"{day.day} {day:%B %Y}"


async def recipients(session: AsyncSession) -> list[Recipient]:
    """Active owners of businesses with a paying Bookings subscription."""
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
            PlatformOrganisation.id,
            PlatformOrganisation.name,
            PlatformOrganisation.slug,
            User.id,
            User.email,
            User.first_name,
            logins,
            AppSubscription.bought_logins,
            AppSubscription.premium,
            AppSubscription.created_at,
        )
        .join(
            AppSubscription, AppSubscription.organisation_id == PlatformOrganisation.id
        )
        .join(Membership, Membership.organisation_id == PlatformOrganisation.id)
        .join(User, User.id == Membership.user_id)
        .where(
            AppSubscription.app_key == "bookings",
            AppSubscription.plan_key == bookings_pricing.PLAN_KEY,
            AppSubscription.status.in_(_NOTIFIED_STATUSES),
            AppSubscription.stripe_subscription_id.is_not(None),
            Membership.role == MembershipRole.OWNER.value,
            Membership.status == MembershipStatus.ACTIVE.value,
            User.is_active.is_(True),
        )
        .order_by(PlatformOrganisation.name, PlatformOrganisation.id, User.email)
    )
    return [
        Recipient(
            organisation_id=str(org_id),
            business_name=name,
            slug=slug,
            user_id=str(user_id),
            email=email,
            first_name=first_name,
            staff_logins=int(count),
            bought_logins=bought,
            premium=bool(premium),
            created_at=created_at,
        )
        for (
            org_id,
            name,
            slug,
            user_id,
            email,
            first_name,
            count,
            bought,
            premium,
            created_at,
        ) in rows.all()
    ]


def _props(
    recipient: Recipient, options: NoticeOptions, plan_url: str
) -> dict[str, Any]:
    return {
        "baseMonthlyMinor": bookings_pricing.BASE_MONTHLY_MINOR,
        "businessName": recipient.business_name,
        "companyName": COMPANY_NAME,
        "extraLoginMonthlyMinor": bookings_pricing.EXTRA_LOGIN_MONTHLY_MINOR,
        "firstInvoiceDate": format_day(options.first_invoice_date),
        "planUrl": plan_url,
        "postalAddress": options.postal_address,
        "premiumMessagesIncluded": bookings_pricing.PREMIUM_MESSAGES_INCLUDED,
        "premiumMonthlyMinor": bookings_pricing.PREMIUM_MONTHLY_MINOR,
        "previousMonthlyMinor": recipient.previous_minor,
        "recipientFirstName": recipient.first_name,
        "senderFirstName": options.sender_first_name,
        "staffLogins": max(recipient.staff_logins, 1),
    }


def _refusal(options: NoticeOptions) -> str | None:
    if options.first_invoice_date < options.today + timedelta(days=NOTICE_DAYS):
        return f"the first new invoice must be at least {NOTICE_DAYS} days away"
    if not email_settings.EMAIL_RENDER_URL:
        return "EMAIL_RENDER_URL is not set (this template has no Jinja fallback)"
    if not options.sender_first_name.strip() or not options.postal_address.strip():
        return "sender first name and postal address are required"
    return None


def _dedupe_key(options: NoticeOptions, recipient: Recipient) -> str:
    return (
        f"{TEMPLATE}:{options.first_invoice_date.isoformat()}:"
        f"{recipient.organisation_id}:{recipient.user_id}"
    )


async def other_dates_sent(
    session: AsyncSession, first_invoice_date: date
) -> list[str]:
    """First-invoice dates of notices already queued for another date."""
    keys = await session.scalars(
        select(OutboundEmail.dedupe_key).where(
            OutboundEmail.dedupe_key.like(f"{TEMPLATE}:%")
        )
    )
    dates = {key.split(":")[1] for key in keys if key and key.count(":") >= 3}
    return sorted(dates - {first_invoice_date.isoformat()})


async def run(
    session: AsyncSession,
    options: NoticeOptions,
    *,
    send: bool,
    force_new_date: bool = False,
) -> NoticeReport:
    """List the recipients; queue the notices only when ``send`` is True."""
    if send and (reason := _refusal(options)):
        raise NoticeRefusedError(reason)
    if send and not force_new_date:
        earlier = await other_dates_sent(session, options.first_invoice_date)
        if earlier:
            raise NoticeRefusedError(
                f"notices were already queued for {', '.join(earlier)}; a new date "
                "mails every owner again (pass --force-new-date if that is intended)"
            )
    found = await recipients(session)
    report = NoticeReport(sent=send, recipients=found)
    for recipient in found:
        if not recipient.on_old_flat_price:
            report.skipped.append(recipient)
        elif await is_suppressed(session=session, email=recipient.email):
            report.suppressed.append(recipient)
    if not send:
        return report
    plan_urls = {r.slug: studio_plan_page(r.slug) for r in found}
    if any(url is None for url in plan_urls.values()):
        raise NoticeRefusedError("BOOKINGS_APP_URL is not set")
    day = format_day(options.first_invoice_date)
    for recipient in found:
        if recipient in report.suppressed or recipient in report.skipped:
            continue
        if await enqueue_email_once(
            session=session,
            to_email=recipient.email,
            subject=f"Barrels Bookings pricing from {day}",
            dedupe_key=_dedupe_key(options, recipient),
            template=TEMPLATE,
            props=_props(recipient, options, plan_urls[recipient.slug] or ""),
            organisation_id=recipient.organisation_id,
        ):
            report.queued += 1
    await session.commit()
    return report


def _print(
    report: NoticeReport, options: NoticeOptions, *, show_emails: bool = False
) -> None:
    out = sys.stdout
    mode = "SEND" if report.sent else "DRY RUN (nothing sent; add --send)"
    out.write(f"{mode}: first new invoice {format_day(options.first_invoice_date)}\n")
    for r in report.recipients:
        if r in report.skipped:
            mark = " [skipped: new items, Premium or newer than the launch, not sent, contact directly]"
            price = "price not stated"
        else:
            mark = (
                " [suppressed: not sent, contact directly]"
                if r in report.suppressed
                else ""
            )
            price = f"XCD {r.previous_minor / 100:g} -> XCD {r.new_minor / 100:g}"
        who = f"{r.first_name} <{r.email}>" if show_emails else mask_email(r.email)
        out.write(
            f"- {r.business_name} | {who} | {r.staff_logins} logins | {price}{mark}\n"
        )
    out.write(
        f"{len(report.recipients)} recipients, {len(report.suppressed)} suppressed, "
        f"{len(report.skipped)} skipped, {report.queued} queued\n"
    )
    if not report.sent and (reason := _refusal(options)):
        out.write(f"A send would be refused: {reason}\n")


async def main(
    options: NoticeOptions,
    *,
    send: bool,
    force_new_date: bool = False,
    show_emails: bool = False,
) -> int:
    from src.database import async_session_factory

    async with async_session_factory() as session:
        try:
            report = await run(
                session, options, send=send, force_new_date=force_new_date
            )
        except NoticeRefusedError as error:
            sys.stderr.write(f"Refused, nothing sent: {error}\n")
            return 2
    _print(report, options, show_emails=show_emails)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--first-invoice-date", type=date.fromisoformat, required=True)
    parser.add_argument("--sender-first-name", required=True)
    parser.add_argument("--postal-address", required=True)
    parser.add_argument(
        "--send",
        action="store_true",
        help="queue the notices (owner-approved); without it nothing is sent",
    )
    parser.add_argument(
        "--force-new-date",
        action="store_true",
        help="send although notices were queued for another first-invoice date",
    )
    parser.add_argument(
        "--show-emails",
        action="store_true",
        help="print full addresses and first names (masked by default)",
    )
    return parser


if __name__ == "__main__":
    args = build_parser().parse_args()
    raise SystemExit(
        asyncio.run(
            main(
                NoticeOptions(
                    first_invoice_date=args.first_invoice_date,
                    sender_first_name=args.sender_first_name,
                    postal_address=args.postal_address,
                ),
                send=args.send,
                force_new_date=args.force_new_date,
                show_emails=args.show_emails,
            )
        )
    )
