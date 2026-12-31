"""Roles made of grant-only keys (ADR-0069, ADR-0080).

Owners and admins do not hold such keys through their role. An owner with a two-step
account session gives and ends the roles, and the roles never carry a right to delegate.
Product-neutral: any registered grant-only role serves as the example.
"""

from collections.abc import Awaitable, Callable
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as auth_service
from src.auth.models import User
from src.exceptions import AppException
from src.organisations import grants, members, role_bundles, service
from src.organisations.exceptions import GrantNotHeldError
from src.organisations.models import (
    Membership,
    MembershipGrant,
    MembershipRole,
    MembershipStatus,
    PlatformOrganisation,
    new_grant_id,
)
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org
from tests.organisations.test_grant_cascade import (
    _context,
    _grant,
    _is_live,
    _membership,
)

ROLE = sorted(grants.GRANT_ONLY_ROLES)[0]
PRODUCT = ROLE.partition("-")[0]


def test_a_bundle_is_wholly_grant_only_or_wholly_ordinary() -> None:
    """A mixed bundle could be given by nobody, and nothing would say so."""
    mixed = [
        name
        for name, keys in role_bundles.ROLE_BUNDLES.items()
        if keys & grants.GRANT_ONLY and not keys <= grants.GRANT_ONLY
    ]
    assert mixed == []


def test_no_default_role_holds_a_grant_only_key() -> None:
    assert not set(role_bundles.DEFAULT_BUNDLES.values()) & grants.GRANT_ONLY_ROLES


async def _row(
    db: AsyncSession,
    org: PlatformOrganisation,
    target: User,
    role_key: str,
    granter: User | None = None,
) -> MembershipGrant:
    row = MembershipGrant(
        id=new_grant_id(),
        membership_id=(await _membership(db, org.id, target)).id,
        organisation_id=org.id,
        role_key=role_key,
        granted_by=granter.id if granter else None,
    )
    db.add(row)
    await db.commit()
    return row


@pytest.mark.parametrize("how", ["removed", "to_admin", "to_member", "deleted"])
async def test_an_owner_who_leaves_ends_only_the_roles_they_gave(
    db_async: AsyncSession, how: str
) -> None:
    leaving = await make_user(db_async)
    staying = await make_user(db_async)
    lead = await make_user(db_async)
    member = await make_user(db_async)
    org = await make_org(
        db_async,
        "Leaving owner",
        members=(
            (leaving, MembershipRole.OWNER),
            (staying, MembershipRole.OWNER),
            (lead, MembershipRole.MEMBER),
            (member, MembershipRole.MEMBER),
        ),
        apps=("events", PRODUCT),
    )
    team = await _grant(db_async, staying, org, lead, "events-team")
    passed_on = await _grant(db_async, lead, org, member, "events-team")
    closed = await _row(db_async, org, lead, ROLE, leaving)

    target = await _membership(db_async, org.id, leaving)
    actor = await _membership(db_async, org.id, staying)
    if how == "removed":
        await members.apply_removal(
            db_async,
            org.id,
            target.id,
            actor_id=staying.id,
            actor_membership_id=actor.id,
        )
    elif how == "deleted":
        await auth_service.delete_user(session=db_async, user=leaving)
    else:
        await members.apply_role_change(
            db_async,
            org.id,
            target.id,
            MembershipRole.ADMIN if how == "to_admin" else MembershipRole.MEMBER,
            actor_id=staying.id,
            actor_membership_id=actor.id,
        )
    await db_async.commit()

    assert not await _is_live(db_async, closed)
    assert await _is_live(db_async, team)
    assert await _is_live(db_async, passed_on)


@pytest.mark.parametrize("role_key", [ROLE, f"{PRODUCT}-retired"])
async def test_only_an_owner_with_two_step_sign_in_ends_the_role(
    db_async: AsyncSession,
    mfa_admin: Callable[[], Awaitable[tuple[User, dict[str, Any]]]],
    role_key: str,
) -> None:
    """Also a role whose bundle was retired: its name no longer says what it held."""
    owner, headers = await mfa_admin()
    admin = await make_user(db_async)
    member = await make_user(db_async)
    org = await make_org(
        db_async,
        "Two-step owner",
        members=(
            (owner, MembershipRole.OWNER),
            (admin, MembershipRole.ADMIN),
            (member, MembershipRole.MEMBER),
        ),
        apps=(PRODUCT,),
    )
    row = await _row(db_async, org, member, role_key)
    with pytest.raises(GrantNotHeldError):
        await grants.revoke_grant(
            db_async, await _context(db_async, admin, org), grant_id=row.id
        )
    context = await _context(db_async, owner, org)
    with pytest.raises(AppException) as refused:
        await grants.revoke_grant(db_async, context, grant_id=row.id)
    assert refused.value.status_code == 403
    token = headers["Authorization"].removeprefix("Bearer ")
    ended = await grants.revoke_grant(db_async, context, grant_id=row.id, token=token)
    assert ended.revoked_at is not None


async def test_the_role_list_says_which_roles_need_two_step_sign_in(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    owner = await make_user(db_async)
    org = await make_org(
        db_async,
        "Two steps",
        members=((owner, MembershipRole.OWNER),),
        apps=("events", PRODUCT),
    )
    await db_async.commit()
    listed = await async_client.get(
        "/api/v1/organisations/org/role-bundles", headers=headers_for(owner, org.id)
    )
    assert listed.status_code == 200, listed.text
    needing = {row["role_key"] for row in listed.json() if row["needs_two_step"]}
    assert ROLE in needing
    assert needing == grants.GRANT_ONLY_ROLES & {
        row["role_key"] for row in listed.json()
    }


async def test_the_member_queries_answer_like_effective_keys(
    db_async: AsyncSession,
) -> None:
    """``holders`` and ``holds_key`` repeat the rule of ``effective_keys`` for a whole
    organisation. Every way to hold or lose a key is a member here."""
    people = {
        name: await make_user(db_async)
        for name in (
            "owner",
            "admin",
            "plain",
            "ordinary",
            "grant_only",
            "expired",
            "revoked",
            "removed",
            "by_leaver",
            "leaver",
        )
    }
    roles = {"owner": MembershipRole.OWNER, "admin": MembershipRole.ADMIN}
    org = await make_org(
        db_async,
        "Same answer",
        members=tuple(
            (user, roles.get(name, MembershipRole.MEMBER))
            for name, user in people.items()
        ),
        apps=("events", PRODUCT),
    )
    await _row(db_async, org, people["ordinary"], "events-team")
    await _row(db_async, org, people["grant_only"], ROLE)
    await _row(db_async, org, people["removed"], "events-team")
    await _row(db_async, org, people["by_leaver"], "events-team", people["leaver"])
    expired = await _row(db_async, org, people["expired"], "events-team")
    expired.expires_at = utc_now() - timedelta(minutes=1)
    revoked = await _row(db_async, org, people["revoked"], "events-team")
    revoked.revoked_at = utc_now()
    for name in ("removed", "leaver"):
        member = await _membership(db_async, org.id, people[name])
        member.status = MembershipStatus.REMOVED.value
    await db_async.commit()

    keys = role_bundles.ROLE_BUNDLES["events-team"] | role_bundles.ROLE_BUNDLES[ROLE]
    for entitled in (True, False):
        await service.set_app_enabled(
            db_async, organisation_id=org.id, app_key=PRODUCT, enabled=entitled
        )
        await db_async.commit()
        expected = {}
        for user in people.values():
            membership = await _membership(db_async, org.id, user)
            held = keys & await grants.effective_keys(db_async, membership=membership)
            if held:
                expected[user.id] = held
        names = {name for name, user in people.items() if user.id in expected}
        assert names == {"owner", "admin", "ordinary"} | (
            {"grant_only"} if entitled else set()
        )
        assert (
            await grants.holders(db_async, organisation_id=org.id, permission_keys=keys)
            == expected
        )
        for key in keys:
            listed = await db_async.scalars(
                select(Membership.user_id).where(
                    grants.holds_key(organisation_id=org.id, permission_key=key)
                )
            )
            assert set(listed.all()) == {
                who for who, held in expected.items() if key in held
            }, key
