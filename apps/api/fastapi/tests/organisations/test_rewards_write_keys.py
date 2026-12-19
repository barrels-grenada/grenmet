"""Rewards organisation writes need their own ``.manage`` key (#4346).

An organisation admin check used to guard these routes. Owners and admins hold every
product key through the role rule, so they keep exactly the access they had. A plain
member never held it, and no default bundle carries a ``.manage`` key, so nobody gains
or loses access.
"""

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.config import settings
from src.organisations import grants, role_bundles
from src.organisations.models import Membership, MembershipRole
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

API = settings.API_V1_STR
ID = "00000000-0000-0000-0000-000000000001"

#: (method, path, key the route needs)
WRITE_ROUTES = (
    ("POST", "/rewards/org/venues", "rewards.venues.manage"),
    ("GET", f"/rewards/org/venues/{ID}/qr-token", "rewards.venues.manage"),
    ("POST", "/rewards/org/trails", "rewards.trails.manage"),
    ("PATCH", f"/rewards/org/trails/{ID}", "rewards.trails.manage"),
    ("POST", f"/rewards/org/trails/{ID}/stops", "rewards.trails.manage"),
    ("POST", "/rewards/org/achievements", "rewards.achievements.manage"),
    ("POST", "/rewards/org/challenges", "rewards.challenges.manage"),
    ("POST", f"/rewards/org/challenges/{ID}/pause", "rewards.challenges.manage"),
    ("POST", f"/rewards/org/challenges/{ID}/resume", "rewards.challenges.manage"),
    ("POST", "/rewards/programs", "rewards.programs.manage"),
    ("PATCH", f"/rewards/programs/{ID}", "rewards.programs.manage"),
    ("POST", f"/rewards/org/programs/{ID}/pause", "rewards.programs.manage"),
    ("POST", f"/rewards/org/programs/{ID}/resume", "rewards.programs.manage"),
)
KEYS = {key for _method, _path, key in WRITE_ROUTES}


def test_no_default_bundle_carries_a_manage_key() -> None:
    """Members never held these routes, so no default bundle may hand them out."""
    held_by_default = {
        key
        for bundle_key in role_bundles.DEFAULT_BUNDLES.values()
        for key in role_bundles.ROLE_BUNDLES[bundle_key]
    }
    assert not held_by_default & KEYS


@pytest.mark.parametrize("role", [MembershipRole.OWNER, MembershipRole.ADMIN])
async def test_owners_and_admins_hold_every_key_and_members_none(
    db_async: AsyncSession, role: MembershipRole
) -> None:
    holder = await make_user(db_async)
    member = await make_user(db_async)
    organisation = await make_org(
        db_async,
        "Manage keys",
        members=((holder, role), (member, MembershipRole.MEMBER)),
        apps=("rewards",),
    )
    held: dict[str, frozenset[str]] = {}
    for user in (holder, member):
        membership = await db_async.scalar(
            select(Membership).where(
                Membership.organisation_id == organisation.id,
                Membership.user_id == user.id,
            )
        )
        assert membership is not None
        held[user.id] = await grants.effective_keys(db_async, membership=membership)
    assert held[holder.id] >= KEYS
    assert not KEYS & held[member.id]


@pytest.mark.parametrize(("method", "path", "key"), WRITE_ROUTES)
async def test_a_member_is_refused_and_an_admin_is_not(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    method: str,
    path: str,
    key: str,
) -> None:
    member = await make_user(db_async)
    admin = await make_user(db_async)
    organisation = await make_org(
        db_async,
        "Manage routes",
        members=((member, MembershipRole.MEMBER), (admin, MembershipRole.ADMIN)),
        apps=("rewards",),
    )
    body = None if method == "GET" else {}
    denied = await async_client.request(
        method,
        f"{API}{path}",
        headers=headers_for(member, organisation.id),
        json=body,
    )
    assert denied.status_code == 403, f"{path} ({key}) served a plain member"
    allowed = await async_client.request(
        method,
        f"{API}{path}",
        headers=headers_for(admin, organisation.id),
        json=body,
    )
    assert allowed.status_code != 403, f"{path} ({key}) refused an admin"
