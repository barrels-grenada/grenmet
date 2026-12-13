"""Bookings studio setup behind their own organisation keys (#3424 B7 setup slice). RED until built.

The studio setup writes (profile, gallery, services, providers, working hours, closures,
exceptions and calendar feeds) and the calendar feed status are gated by the organisation
ADMIN role today (``BookingsOrgAdmin``). The profile, gallery, service and provider reads
already use ``bookings.read`` (``BookingsOrgRead``), so they are not in this file. The
decision: each action gets its own organisation key, in the org ADMIN role bundle by default, granted to members through a role
bundle (``src/organisations/role_bundles.py``). The bundle names are the proposal in the
PR body; the builder declares them. Until then the bundle assertions fail with a message
naming the bundle.

Customer notes and the booking lifecycle are not in this file (their own PRs). Deposits
stay with the payments and deposit keys.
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
ID = uuid.UUID(int=1)


@dataclass(frozen=True)
class Action:
    name: str
    method: str
    path: str
    key: str

    @property
    def bundle(self) -> str:
        return self.key.replace(".", "-").replace("_", "-")


ACTIONS = (
    Action("update_profile", "PUT", f"{API}/org/profile", "bookings.profile.update"),
    Action("add_gallery_photo", "POST", f"{API}/org/gallery", "bookings.gallery.add"),
    Action(
        "reorder_gallery", "PUT", f"{API}/org/gallery/order", "bookings.gallery.reorder"
    ),
    Action(
        "remove_gallery_photo",
        "DELETE",
        f"{API}/org/gallery/{ID}",
        "bookings.gallery.remove",
    ),
    Action("create_service", "POST", f"{API}/org/services", "bookings.services.create"),
    Action(
        "update_service",
        "PATCH",
        f"{API}/org/services/{ID}",
        "bookings.services.update",
    ),
    Action(
        "create_provider", "POST", f"{API}/org/providers", "bookings.providers.create"
    ),
    Action(
        "update_provider",
        "PATCH",
        f"{API}/org/providers/{ID}",
        "bookings.providers.update",
    ),
    Action(
        "set_provider_offer",
        "PUT",
        f"{API}/org/providers/{ID}/services/{ID}/offer",
        "bookings.provider_offers.set",
    ),
    Action(
        "clear_provider_offer",
        "DELETE",
        f"{API}/org/providers/{ID}/services/{ID}/offer",
        "bookings.provider_offers.clear",
    ),
    Action(
        "replace_working_hours",
        "PUT",
        f"{API}/org/providers/{ID}/hours",
        "bookings.hours.replace",
    ),
    Action(
        "create_exception",
        "POST",
        f"{API}/org/providers/{ID}/exceptions",
        "bookings.exceptions.create",
    ),
    Action(
        "delete_exception",
        "DELETE",
        f"{API}/org/exceptions/{ID}",
        "bookings.exceptions.delete",
    ),
    Action("create_closure", "POST", f"{API}/org/closures", "bookings.closures.create"),
    Action(
        "delete_closure",
        "DELETE",
        f"{API}/org/closures/{ID}",
        "bookings.closures.delete",
    ),
    Action(
        "get_calendar_feed_status",
        "GET",
        f"{API}/org/calendar-feed",
        "bookings.calendar.read",
    ),
    Action(
        "create_calendar_feed",
        "POST",
        f"{API}/org/calendar-feed",
        "bookings.calendar_feed.create",
    ),
    Action(
        "rotate_calendar_feed",
        "POST",
        f"{API}/org/calendar-feed/rotate",
        "bookings.calendar_feed.rotate",
    ),
    Action(
        "create_external_calendar",
        "POST",
        f"{API}/org/external-calendars",
        "bookings.external_calendars.create",
    ),
    Action(
        "update_external_calendar",
        "PATCH",
        f"{API}/org/external-calendars/{ID}",
        "bookings.external_calendars.update",
    ),
    Action(
        "delete_external_calendar",
        "DELETE",
        f"{API}/org/external-calendars/{ID}",
        "bookings.external_calendars.delete",
    ),
    Action(
        "refresh_external_calendar",
        "POST",
        f"{API}/org/external-calendars/{ID}/refresh",
        "bookings.external_calendars.refresh",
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
        f"no role bundle {bundle!r}: the builder declares the bookings setup keys and bundles"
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
