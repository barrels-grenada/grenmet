"""Bookings studio booking actions behind their own organisation keys (#3424 B7). RED until built.

Today every studio booking action is gated by the organisation ADMIN role, with an API
key (``bookings.write``) as the alternative (``BookingsOrgWrite``). The decision: each
action gets its own organisation permission key, in the org ADMIN role bundle by
default, granted to members through a role bundle (``src/organisations/role_bundles.py``).
The bundle names and keys below are the proposal in the PR body; the builder declares
them. Until then the bundle assertions fail with a message naming the bundle.

The API key path is not changed here: these tests use a member's session token only.
Customer notes are not in this slice: any signed-in member may write them by design,
so no key can be added there without removing access.
"""

import uuid
from dataclasses import dataclass
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import grants, role_bundles, service
from src.organisations.dependencies import OrgContext
from src.organisations.models import Membership, MembershipRole
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

API = "/api/v1/bookings"
BOOKING = uuid.UUID(int=1)


@dataclass(frozen=True)
class Action:
    name: str
    method: str
    path: str
    key: str
    bundle: str


ACTIONS = (
    Action(
        "create_studio_booking",
        "POST",
        f"{API}/org/bookings",
        "bookings.bookings.create",
        "bookings-bookings-create",
    ),
    Action(
        "confirm_studio_booking",
        "POST",
        f"{API}/org/bookings/{BOOKING}/confirm",
        "bookings.bookings.confirm",
        "bookings-bookings-confirm",
    ),
    Action(
        "reschedule_studio_booking",
        "POST",
        f"{API}/org/bookings/{BOOKING}/reschedule",
        "bookings.bookings.reschedule",
        "bookings-bookings-reschedule",
    ),
    Action(
        "decline_studio_booking",
        "POST",
        f"{API}/org/bookings/{BOOKING}/decline",
        "bookings.bookings.decline",
        "bookings-bookings-decline",
    ),
    Action(
        "cancel_studio_booking",
        "POST",
        f"{API}/org/bookings/{BOOKING}/cancel",
        "bookings.bookings.cancel",
        "bookings-bookings-cancel",
    ),
    Action(
        "no_show_studio_booking",
        "POST",
        f"{API}/org/bookings/{BOOKING}/no-show",
        "bookings.bookings.no_show",
        "bookings-bookings-no-show",
    ),
    Action(
        "complete_studio_booking",
        "POST",
        f"{API}/org/bookings/{BOOKING}/complete",
        "bookings.bookings.complete",
        "bookings-bookings-complete",
    ),
)
IDS = [action.name for action in ACTIONS]


async def _setup(db: AsyncSession) -> dict[str, Any]:
    owner, admin, member, other_admin = [await make_user(db) for _ in range(4)]
    org = await make_org(
        db,
        f"Studio {uuid.uuid4().hex[:6]}",
        members=(
            (owner, MembershipRole.OWNER),
            (admin, MembershipRole.ADMIN),
            (member, MembershipRole.MEMBER),
        ),
        apps=("bookings",),
    )
    other = await make_org(
        db,
        f"Other studio {uuid.uuid4().hex[:6]}",
        members=((other_admin, MembershipRole.ADMIN),),
        apps=("bookings",),
    )
    await db.commit()
    return {
        "org": org,
        "other": other,
        "owner": owner,
        "admin": admin,
        "member": member,
        "other_admin": other_admin,
    }


async def _grant(
    db: AsyncSession, org: Any, granter: Any, target: Any, bundle: str
) -> None:
    membership = (
        await db.scalars(
            select(Membership).where(
                Membership.organisation_id == org.id, Membership.user_id == target.id
            )
        )
    ).one()
    resolved = await service.resolve_membership(
        db, user_id=granter.id, organisation_id=org.id
    )
    context = OrgContext(
        organisation=resolved.organisation, membership=resolved.membership, user=granter
    )
    assert bundle in role_bundles.ROLE_BUNDLES, (
        f"no role bundle {bundle!r}: the builder declares the bookings keys and bundles"
    )
    await grants.grant_role(db, context, membership_id=membership.id, role_key=bundle)
    await db.commit()


async def _send(
    client: httpx.AsyncClient, action: Action, user: Any, organisation_id: str
) -> int:
    response = await client.request(
        action.method, action.path, headers=headers_for(user, organisation_id)
    )
    return response.status_code


@pytest.mark.parametrize("action", ACTIONS, ids=IDS)
async def test_org_admin_still_reaches_the_action(
    async_client: httpx.AsyncClient, db_async: AsyncSession, action: Action
) -> None:
    setup = await _setup(db_async)
    status = await _send(async_client, action, setup["admin"], setup["org"].id)
    assert status not in (401, 403), action.name


@pytest.mark.parametrize("action", ACTIONS, ids=IDS)
async def test_a_member_without_the_key_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, action: Action
) -> None:
    setup = await _setup(db_async)
    status = await _send(async_client, action, setup["member"], setup["org"].id)
    assert status == 403, action.name


@pytest.mark.parametrize("action", ACTIONS, ids=IDS)
async def test_a_member_granted_only_this_key_reaches_this_action(
    async_client: httpx.AsyncClient, db_async: AsyncSession, action: Action
) -> None:
    setup = await _setup(db_async)
    await _grant(db_async, setup["org"], setup["owner"], setup["member"], action.bundle)
    status = await _send(async_client, action, setup["member"], setup["org"].id)
    assert status not in (401, 403), action.name


@pytest.mark.parametrize("action", ACTIONS, ids=IDS)
async def test_a_member_granted_only_this_key_is_refused_every_other_action(
    async_client: httpx.AsyncClient, db_async: AsyncSession, action: Action
) -> None:
    setup = await _setup(db_async)
    await _grant(db_async, setup["org"], setup["owner"], setup["member"], action.bundle)
    for other in ACTIONS:
        if other.key == action.key:
            continue
        status = await _send(async_client, other, setup["member"], setup["org"].id)
        assert status == 403, f"{other.name} with only {action.key}"


@pytest.mark.parametrize("action", ACTIONS, ids=IDS)
async def test_another_organisations_admin_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, action: Action
) -> None:
    setup = await _setup(db_async)
    status = await _send(async_client, action, setup["other_admin"], setup["org"].id)
    assert status in (403, 404), action.name
