"""Inviting staff to a Bookings business needs a login slot (#3460)."""

import uuid
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.billing.app_subscriptions import STRIPE_STATUS
from src.billing.models import (
    AppSubscription,
    AppSubscriptionStatus,
    Plan,
    PlanPrice,
)
from src.bookings import logins
from src.notifications.models import OutboundEmail
from src.organisations import service
from src.organisations.models import (
    EntitlementSource,
    Membership,
    MembershipRole,
    MembershipStatus,
    PlatformOrganisation,
)
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

API = "/api/v1/organisations"
PLAN = "bookings-monthly"


@pytest.mark.parametrize(
    ("statuses", "count", "reason"),
    [
        ({"active"}, 1, None),
        ({"active"}, 40, None),
        ({"past_due"}, 1, "past_due"),
        ({"past_due"}, 0, "past_due"),
        ({"canceled", "past_due"}, 3, "past_due"),
        (set(), 0, None),
        (set(), 1, "subscription_required"),
        ({"incomplete"}, 1, "subscription_required"),
        ({"canceled"}, 2, "subscription_required"),
        ({"unpaid"}, 1, "subscription_required"),
    ],
)
def test_refusal_reason(statuses: set[str], count: int, reason: str | None) -> None:
    assert logins.refusal_reason(statuses=statuses, logins=count) == reason


async def _business(
    db: AsyncSession,
    *,
    source: EntitlementSource | None,
    status: str | None,
    app_key: str = "bookings",
    name: str = "Slot Co",
) -> tuple[object, PlatformOrganisation]:
    owner = await make_user(db)
    org = await make_org(db, name, members=((owner, MembershipRole.OWNER),))
    if source is not None:
        await service.set_app_enabled(
            db, organisation_id=org.id, app_key=app_key, enabled=True, source=source
        )
    if status is not None:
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
                id=uuid.uuid4(),
                organisation_id=org.id,
                plan_key=PLAN,
                app_key="bookings",
                channel="stripe",
                currency="XCD",
                status=status,
                stripe_subscription_id=f"sub_test_{uuid.uuid4().hex[:8]}",
            )
        )
    await db.commit()
    return owner, org


async def _invite(
    client: httpx.AsyncClient,
    owner: object,
    org: PlatformOrganisation,
    email: str,
    role: str = "member",
) -> httpx.Response:
    return await client.post(
        f"{API}/{org.id}/invitations",
        json={"email": email, "role": role},
        headers=headers_for(owner, org.id),
    )


async def test_a_paying_business_may_invite_without_a_cap(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    owner, org = await _business(
        db_async, source=EntitlementSource.SUBSCRIPTION, status="active"
    )

    for n in range(3):
        response = await _invite(async_client, owner, org, f"staff{n}@example.com")
        assert response.status_code == 201


async def test_a_past_due_business_cannot_invite(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    owner, org = await _business(
        db_async, source=EntitlementSource.SUBSCRIPTION, status="past_due"
    )

    response = await _invite(async_client, owner, org, "late@example.com")

    assert response.status_code == 402
    body = response.json()
    assert body["code"] == "LOGINS_REQUIRED"
    assert body["reason"] == "past_due"


async def test_a_trial_business_has_one_login(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    owner, org = await _business(db_async, source=EntitlementSource.TRIAL, status=None)

    response = await _invite(async_client, owner, org, "trial@example.com")

    assert response.status_code == 402
    assert response.json()["code"] == "LOGINS_REQUIRED"
    assert response.json()["reason"] == "subscription_required"


async def test_a_refused_invite_writes_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    owner, org = await _business(db_async, source=EntitlementSource.TRIAL, status=None)

    await _invite(async_client, owner, org, "none@example.com")
    pending = await async_client.get(
        f"{API}/{org.id}/invitations", headers=headers_for(owner, org.id)
    )

    assert pending.status_code == 200
    assert pending.json() == []


@pytest.mark.parametrize("status", [None, "canceled"])
async def test_a_manual_grant_is_grandfathered(
    async_client: httpx.AsyncClient, db_async: AsyncSession, status: str | None
) -> None:
    owner, org = await _business(
        db_async, source=EntitlementSource.MANUAL, status=status
    )

    response = await _invite(async_client, owner, org, "old@example.com")

    assert response.status_code == 201


async def test_an_organisation_without_bookings_is_not_checked(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    owner, org = await _business(db_async, source=None, status=None)

    response = await _invite(async_client, owner, org, "other@example.com")

    assert response.status_code == 201


@pytest.mark.parametrize("status", ["unpaid", "incomplete", "canceled"])
async def test_a_lapsed_subscription_is_like_no_subscription(
    async_client: httpx.AsyncClient, db_async: AsyncSession, status: str
) -> None:
    owner, org = await _business(
        db_async, source=EntitlementSource.SUBSCRIPTION, status=status
    )

    response = await _invite(async_client, owner, org, "lapsed@example.com")

    assert response.status_code == 402
    assert response.json()["reason"] == "subscription_required"


def test_a_stripe_trial_is_stored_as_active_and_so_counts_as_paying() -> None:
    # They committed through Checkout (#3460): trialing is stored as active.
    assert STRIPE_STATUS["trialing"] is AppSubscriptionStatus.ACTIVE
    assert logins.refusal_reason(statuses={"active"}, logins=5) is None


async def _remove_owner(db: AsyncSession, org: PlatformOrganisation) -> None:
    rows = await db.scalars(
        select(Membership).where(
            Membership.organisation_id == org.id,
            Membership.role == MembershipRole.OWNER.value,
        )
    )
    for row in rows.all():
        row.status = MembershipStatus.REMOVED.value
    await db.commit()


@pytest.mark.parametrize("status", [None, "past_due", "canceled"])
async def test_a_replacement_owner_is_allowed_when_there_is_no_active_owner(
    db_async: AsyncSession, status: str | None
) -> None:
    # Only an owner may issue an owner invitation (staff tools do it with no owner
    # left), so the guard is called directly with the owner gone.
    _owner, org = await _business(
        db_async, source=EntitlementSource.SUBSCRIPTION, status=status
    )
    await _remove_owner(db_async, org)

    await logins.require_login_slot(db_async, org.id, "owner")


@pytest.mark.parametrize("status", [None, "past_due", "canceled"])
async def test_an_owner_role_invite_from_an_owner_of_a_lapsed_business_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, status: str | None
) -> None:
    owner, org = await _business(
        db_async, source=EntitlementSource.SUBSCRIPTION, status=status
    )

    response = await _invite(async_client, owner, org, "free@example.com", role="owner")

    assert response.status_code == 402
    assert response.json()["code"] == "LOGINS_REQUIRED"


async def test_an_active_subscription_allows_owner_invites_without_a_cap(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    owner, org = await _business(
        db_async, source=EntitlementSource.SUBSCRIPTION, status="active"
    )

    for n in range(3):
        sent = await _invite(
            async_client, owner, org, f"co{n}@example.com", role="owner"
        )
        assert sent.status_code == 201


async def test_another_product_is_not_checked_even_on_a_trial_grant(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    owner, org = await _business(
        db_async, source=EntitlementSource.TRIAL, status=None, app_key="events"
    )

    assert (
        await _invite(async_client, owner, org, "ev@example.com")
    ).status_code == 201


async def test_a_disabled_bookings_grant_is_not_checked(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    owner, org = await _business(db_async, source=EntitlementSource.TRIAL, status=None)
    await service.set_app_enabled(
        db_async, organisation_id=org.id, app_key="bookings", enabled=False
    )
    await db_async.commit()

    assert (
        await _invite(async_client, owner, org, "off@example.com")
    ).status_code == 201


async def test_one_business_does_not_affect_another(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    paying_owner, paying = await _business(
        db_async, source=EntitlementSource.SUBSCRIPTION, status="active", name="Pays"
    )
    late_owner, late = await _business(
        db_async, source=EntitlementSource.SUBSCRIPTION, status="past_due", name="Late"
    )
    trial_owner, trial = await _business(
        db_async, source=EntitlementSource.TRIAL, status=None, name="Trial"
    )

    ok = await _invite(async_client, paying_owner, paying, "a@example.com")
    refused_late = await _invite(async_client, late_owner, late, "b@example.com")
    refused_trial = await _invite(async_client, trial_owner, trial, "c@example.com")
    again = await _invite(async_client, paying_owner, paying, "d@example.com")

    assert ok.status_code == again.status_code == 201
    assert refused_late.json()["reason"] == "past_due"
    assert refused_trial.json()["reason"] == "subscription_required"


async def _accept(
    client: httpx.AsyncClient, db: AsyncSession, email: str
) -> httpx.Response:
    mail = (
        await db.scalars(
            select(OutboundEmail)
            .where(OutboundEmail.to_email == email)
            .order_by(OutboundEmail.created_at.desc())
        )
    ).first()
    assert mail is not None
    token = parse_qs(urlparse(mail.props["acceptLink"]).query)["token"][0]
    invitee = await make_user(db, email=email)
    await db.commit()
    return await client.post(
        f"{API}/invitations/accept", json={"token": token}, headers=headers_for(invitee)
    )


@pytest.mark.parametrize(
    ("later", "accepted"), [("active", 200), ("past_due", 402), ("canceled", 402)]
)
async def test_an_invitation_cannot_be_accepted_after_the_business_stopped_paying(
    async_client: httpx.AsyncClient, db_async: AsyncSession, later: str, accepted: int
) -> None:
    owner, org = await _business(
        db_async, source=EntitlementSource.SUBSCRIPTION, status="active"
    )
    sent = await _invite(async_client, owner, org, "later@example.com")
    assert sent.status_code == 201
    row = await db_async.scalar(
        select(AppSubscription).where(AppSubscription.organisation_id == org.id)
    )
    assert row is not None
    row.status = later
    await db_async.commit()

    response = await _accept(async_client, db_async, "later@example.com")

    assert response.status_code == accepted
    if accepted == 402:
        assert response.json()["code"] == "LOGINS_REQUIRED"


async def test_an_owner_invitation_is_acceptable_while_past_due_only_without_an_owner(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    owner, org = await _business(
        db_async, source=EntitlementSource.SUBSCRIPTION, status="active"
    )
    await _invite(async_client, owner, org, "heir@example.com", role="owner")
    await _invite(async_client, owner, org, "extra@example.com", role="owner")
    row = await db_async.scalar(
        select(AppSubscription).where(AppSubscription.organisation_id == org.id)
    )
    assert row is not None
    row.status = "past_due"
    await db_async.commit()

    # An owner still exists: counted like any login, so refused.
    assert (
        await _accept(async_client, db_async, "heir@example.com")
    ).status_code == 402

    await _remove_owner(db_async, org)

    # The last owner left: a replacement is let in.
    assert (
        await _accept(async_client, db_async, "extra@example.com")
    ).status_code == 200
