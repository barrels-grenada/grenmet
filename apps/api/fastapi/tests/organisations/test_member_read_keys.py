"""Organisation read routes that used to admit any member now need their own key (#4346).

Rewards, Contacts and the Bookings customer list each read through a small key, held by
owners and admins and by the default bundle every member of the product gets
(``role_bundles.DEFAULT_BUNDLES``), so nobody who could read before loses access. An admin
who takes the default bundle away from a member now refuses that member (403).
"""

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.config import settings
from src.organisations import role_bundles
from src.organisations.models import (
    Membership,
    MembershipGrant,
    MembershipRole,
    PlatformOrganisation,
)
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

API = settings.API_V1_STR
CONTACT = "contact_missing"

#: (path, key the route needs)
READ_ROUTES = (
    ("/rewards/org/venues", "rewards.venues.read"),
    ("/rewards/org/trails", "rewards.trails.read"),
    ("/rewards/org/achievements", "rewards.achievements.read"),
    ("/rewards/org/leaderboard", "rewards.leaderboard.read"),
    ("/rewards/org/challenges", "rewards.challenges.read"),
    ("/rewards/org/entries", "rewards.entries.read"),
    ("/rewards/org/redemptions", "rewards.redemptions.read"),
    ("/contacts/org/contacts", "contacts.contacts.read"),
    (f"/contacts/org/contacts/{CONTACT}", "contacts.contacts.read"),
    (f"/contacts/org/contacts/{CONTACT}/consents", "contacts.consents.read"),
    ("/bookings/org/customers", "bookings.customers.read"),
)
PRODUCTS = ("rewards", "contacts", "bookings")


def test_every_key_is_in_a_default_bundle() -> None:
    """Members keep what they could read: each key sits in its product's default bundle."""
    held = {
        key
        for product, bundle in role_bundles.DEFAULT_BUNDLES.items()
        if product in PRODUCTS
        for key in role_bundles.ROLE_BUNDLES[bundle]
    }
    assert {key for _path, key in READ_ROUTES} <= held


async def _setup(
    db: AsyncSession, role: MembershipRole
) -> tuple[User, PlatformOrganisation, dict[str, str]]:
    user = await make_user(db)
    organisation = await make_org(
        db, "Read keys", members=((user, role),), apps=PRODUCTS
    )
    return user, organisation, headers_for(user, organisation.id)


@pytest.mark.parametrize("role", [MembershipRole.MEMBER, MembershipRole.ADMIN])
async def test_a_member_with_the_default_grants_is_served(
    async_client: httpx.AsyncClient, db_async: AsyncSession, role: MembershipRole
) -> None:
    _user, _org, headers = await _setup(db_async, role)
    for path, key in READ_ROUTES:
        response = await async_client.get(f"{API}{path}", headers=headers)
        assert response.status_code != 403, f"{path} ({key}) refused a default member"


async def test_a_member_without_the_grants_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user, organisation, headers = await _setup(db_async, MembershipRole.MEMBER)
    membership = await db_async.scalar(
        select(Membership).where(
            Membership.organisation_id == organisation.id,
            Membership.user_id == user.id,
        )
    )
    assert membership is not None
    for grant in (
        await db_async.scalars(
            select(MembershipGrant).where(
                MembershipGrant.membership_id == membership.id
            )
        )
    ).all():
        grant.revoked_at = utc_now()
    await db_async.commit()
    for path, key in READ_ROUTES:
        response = await async_client.get(f"{API}{path}", headers=headers)
        assert response.status_code == 403, (
            f"{path} ({key}) served a member with no key"
        )
