"""The Bookings price-change notice sender (#2898).

A dry run lists who would get the notice and queues nothing; only ``send=True``
queues mail, once per owner and first-invoice date. Nothing here reaches Stripe.
"""

import uuid
from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.billing.models import AppSubscription, Plan, PlanPrice
from src.bookings import price_notice
from src.email_config import email_settings
from src.notifications.models import OutboundEmail
from src.organisations.models import MembershipRole, MembershipStatus
from src.organisations.service import add_member
from tests.factories import make_user
from tests.organisations.support import make_org

PLAN = "bookings-monthly"
TODAY = date(2027, 1, 1)
FIRST_INVOICE = TODAY + timedelta(days=14)


@pytest.fixture(autouse=True)
def _render_configured(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        email_settings, "EMAIL_RENDER_URL", "http://render.example.test/api/email"
    )


#: Before the new prices launched (cutoff 2026-12-10), so the old flat plan.
OLD_SUBSCRIPTION = datetime(2026, 11, 1, tzinfo=UTC).replace(tzinfo=None)


async def _plan(db: AsyncSession) -> None:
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


async def _business(
    db: AsyncSession,
    name: str,
    *,
    logins: int,
    status: str | None = "active",
    sub_id: str | None = "",
    bought_logins: int | None = None,
    premium: bool = False,
    created_at: datetime = OLD_SUBSCRIPTION,
) -> tuple[str, str]:
    """A business whose first login is the owner; returns (org id, owner email)."""
    await _plan(db)
    org = await make_org(db, name)
    owner_email = ""
    for n in range(logins):
        user = await make_user(db)
        if n == 0:
            owner_email = user.email
        await add_member(
            db,
            organisation_id=org.id,
            user_id=user.id,
            role=MembershipRole.OWNER if n == 0 else MembershipRole.MEMBER,
            status=MembershipStatus.ACTIVE,
        )
    if status is not None:
        db.add(
            AppSubscription(
                id=uuid.uuid4(),
                organisation_id=org.id,
                plan_key=PLAN,
                app_key="bookings",
                channel="stripe",
                currency="XCD",
                status=status,
                bought_logins=bought_logins,
                premium=premium,
                created_at=created_at,
                stripe_subscription_id=(
                    f"sub_test_notice_{uuid.uuid4().hex[:8]}"
                    if sub_id == ""
                    else sub_id
                ),
            )
        )
    await db.commit()
    return str(org.id), owner_email


async def _queued(db: AsyncSession) -> int:
    return int(
        await db.scalar(
            select(func.count(OutboundEmail.id)).where(
                OutboundEmail.template == price_notice.TEMPLATE
            )
        )
        or 0
    )


def _options(first_invoice_date: date = FIRST_INVOICE) -> price_notice.NoticeOptions:
    return price_notice.NoticeOptions(
        first_invoice_date=first_invoice_date,
        sender_first_name="Sam",
        postal_address="Barrels Grenada, St. George's, Grenada",
        today=TODAY,
    )


async def test_recipients_are_owners_of_paying_bookings_businesses(
    db_async: AsyncSession,
) -> None:
    paying, owner = await _business(db_async, "Three Logins", logins=3)
    await _business(db_async, "Cancelled Co", logins=2, status="canceled")
    await _business(db_async, "No Subscription", logins=1, status=None)
    await _business(db_async, "Abandoned Checkout", logins=1, sub_id=None)

    recipients = await price_notice.recipients(db_async)

    assert [(r.organisation_id, r.email) for r in recipients] == [(paying, owner)]
    only = recipients[0]
    assert only.staff_logins == 3
    assert only.previous_minor == 3000
    assert only.new_minor == 4000


async def test_dry_run_queues_nothing(db_async: AsyncSession) -> None:
    await _business(db_async, "Dry Run Salon", logins=2)

    report = await price_notice.run(db_async, _options(), send=False)

    assert report.sent is False
    assert len(report.recipients) == 1
    assert report.queued == 0
    assert await _queued(db_async) == 0


async def test_send_queues_one_notice_per_owner_once(db_async: AsyncSession) -> None:
    org_id, owner = await _business(db_async, "Send Salon", logins=1)

    first = await price_notice.run(db_async, _options(), send=True)
    again = await price_notice.run(db_async, _options(), send=True)

    assert (first.queued, again.queued) == (1, 0)
    row = await db_async.scalar(
        select(OutboundEmail).where(OutboundEmail.template == price_notice.TEMPLATE)
    )
    assert row is not None
    assert row.to_email == owner
    assert row.organisation_id == org_id
    assert row.subject == "Barrels Bookings pricing from 15 January 2027"
    assert row.props["baseMonthlyMinor"] == 2000
    assert row.props["extraLoginMonthlyMinor"] == 1000
    assert row.props["premiumMonthlyMinor"] == 3000
    assert row.props["premiumMessagesIncluded"] == 200
    assert row.props["previousMonthlyMinor"] == 3000
    assert row.props["staffLogins"] == 1
    assert row.props["businessName"] == "Send Salon"
    assert row.props["firstInvoiceDate"] == "15 January 2027"


async def test_a_first_invoice_under_14_days_away_is_refused(
    db_async: AsyncSession,
) -> None:
    await _business(db_async, "Too Soon", logins=2)

    with pytest.raises(price_notice.NoticeRefusedError, match="14 days"):
        await price_notice.run(
            db_async,
            _options(first_invoice_date=TODAY + timedelta(days=13)),
            send=True,
        )
    assert await _queued(db_async) == 0


async def test_send_is_refused_without_the_react_renderer(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _business(db_async, "No Renderer", logins=2)
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)

    dry = await price_notice.run(db_async, _options(), send=False)
    assert len(dry.recipients) == 1
    with pytest.raises(price_notice.NoticeRefusedError, match="EMAIL_RENDER_URL"):
        await price_notice.run(db_async, _options(), send=True)
    assert await _queued(db_async) == 0


async def test_dry_run_prints_each_recipient_and_the_totals(
    db_async: AsyncSession, capsys: pytest.CaptureFixture[str]
) -> None:
    _, owner = await _business(db_async, "Printed Salon", logins=3)

    report = await price_notice.run(db_async, _options(), send=False)
    price_notice._print(report, _options())

    out = capsys.readouterr().out
    assert out.startswith("DRY RUN (nothing sent; add --send)")
    masked = price_notice.mask_email(owner)
    assert masked.endswith("@" + owner.split("@")[1])
    assert f"- Printed Salon | {masked} | 3 logins | XCD 30 -> XCD 40\n" in out
    assert owner not in out
    assert out.endswith("1 recipients, 0 suppressed, 0 skipped, 0 queued\n")

    price_notice._print(report, _options(), show_emails=True)
    assert f"<{owner}> | 3 logins" in capsys.readouterr().out


@pytest.mark.parametrize(
    ("bought_logins", "premium"), [(3, False), (None, True), (2, True)]
)
async def test_subscriptions_on_new_items_or_premium_are_never_mailed(
    db_async: AsyncSession,
    capsys: pytest.CaptureFixture[str],
    bought_logins: int | None,
    premium: bool,
) -> None:
    await _business(
        db_async, "New Items", logins=3, bought_logins=bought_logins, premium=premium
    )

    report = await price_notice.run(db_async, _options(), send=True)

    assert report.queued == 0
    assert len(report.skipped) == 1
    assert await _queued(db_async) == 0
    price_notice._print(report, _options())
    out = capsys.readouterr().out
    assert (
        "price not stated [skipped: new items, Premium or newer than the launch, not sent, contact directly]"
        in out
    )
    assert "XCD" not in out


@pytest.mark.parametrize(
    ("created_at", "mailed"),
    [
        (price_notice.NEW_PRICES_LAUNCHED - timedelta(seconds=1), True),
        (price_notice.NEW_PRICES_LAUNCHED, False),
        (price_notice.NEW_PRICES_LAUNCHED + timedelta(days=1), False),
    ],
)
async def test_a_null_bought_logins_row_created_after_launch_is_never_mailed(
    db_async: AsyncSession, created_at: datetime, mailed: bool
) -> None:
    await _business(db_async, "Cutoff", logins=3, created_at=created_at)

    report = await price_notice.run(db_async, _options(), send=True)

    assert report.queued == (1 if mailed else 0)
    assert len(report.skipped) == (0 if mailed else 1)


async def test_a_send_for_another_date_is_refused_unless_forced(
    db_async: AsyncSession,
) -> None:
    await _business(db_async, "Twice Salon", logins=2)
    first = await price_notice.run(db_async, _options(), send=True)
    later = FIRST_INVOICE + timedelta(days=7)

    with pytest.raises(price_notice.NoticeRefusedError, match="force-new-date"):
        await price_notice.run(db_async, _options(later), send=True)
    forced = await price_notice.run(
        db_async, _options(later), send=True, force_new_date=True
    )

    assert (first.queued, forced.queued) == (1, 1)


def test_mask_email_keeps_the_first_letter_and_domain() -> None:
    assert price_notice.mask_email("ann@example.test") == "a***@example.test"
    assert price_notice.mask_email("not-an-address") == "***"
